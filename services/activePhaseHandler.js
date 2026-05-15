/**
 * Active Phase Handler
 * 
 * Handles free-text input when bot is mid-flow (not idle/browsing).
 * Only runs when phase is in an active checkout state.
 */

const axios = require('axios');
const supabase = require('./supabase');
const { setPhase, PHASES, validateGhanaianPhone, parseQuantity, buildCartSummary } = require('./phaseRouter');
const { sendInteractiveButtons } = require('./whatsappHelpers');
const { placeOrder } = require('./orderHandler');
const { detectNetwork } = require('../utils/detectNetwork');
const { triggerKoraIfMomo } = require('../utils/koraHelper');
const { buildPaymentButtons } = require('./buttonHandler');

/**
 * Handle active phase input
 */
async function handleActivePhase(session, message, fromNumber) {
    const phase = session.phase;
    const msgTrimmed = message.trim();
    
    console.log(`[active-phase] Handling phase: ${phase}, message: ${msgTrimmed}`);
    
    let reply = null;
    let buttons = null;
    
    switch (phase) {
        // ═══════════════════════════════════════════════════════════
        // ADDRESS
        // ═══════════════════════════════════════════════════════════
        
        case PHASES.ADDRESS: {
            let address = msgTrimmed;

            // Extract location from Pidgin patterns:
            // "I dey Kasoa" → "Kasoa"
            // "I dey for Kasoa" → "Kasoa"
            // "I dey around Kasoa" → "Kasoa"
            // "I am at Kasoa" → "Kasoa"
            // "am at Kasoa" → "Kasoa"
            const pidginPatterns = [
                /^i\s+dey\s+(?:for\s+|around\s+|at\s+)?(.+)$/i,
                /^i(?:'?m|\s+am)\s+(?:at|in|around|near)\s+(.+)$/i,
                /^am\s+(?:at|in|around|near)\s+(.+)$/i,
                /^dey\s+(?:for\s+|around\s+)?(.+)$/i,
            ];

            for (const pattern of pidginPatterns) {
                const match = address.match(pattern);
                if (match) {
                    address = match[1].trim();
                    console.log(`[address] Extracted from Pidgin: "${msgTrimmed}" → "${address}"`);
                    break;
                }
            }

            if (!address || address.length === 0) {
                reply = "Please type your delivery address.";
                break;
            }

            session.delivery_address = address;
            
            setPhase(session, PHASES.PAYMENT_METHOD);
            reply = `Got it — delivery to ${address}. How would you like to pay?`;
            buttons = await buildPaymentButtons(session.business_name);
            buttons = buttons.map(b => b.id === 'pay_cash'
                ? { ...b, title: session.delivery_type === 'delivery' ? 'Pay on Delivery' : 'Pay on Pickup' }
                : b
            );
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // MOMO NUMBER INPUT
        // ═══════════════════════════════════════════════════════════
        
        case PHASES.MOMO_NUMBER_INPUT: {
            if (session.replacing_momo_for_order) {
                if (!validateGhanaianPhone(msgTrimmed)) {
                    reply = "Please enter a valid Ghanaian number (e.g. 0241234567)";
                    break;
                }
                
                const oid = session.replacing_momo_for_order;
                const net = detectNetwork(msgTrimmed);
                const networkLower = (net || '').toLowerCase() || null;
                
                await supabase
                    .from('orders')
                    .update({
                        momo_number: msgTrimmed,
                        momo_network: networkLower
                    })
                    .eq('id', oid);
                
                session.momo_number = msgTrimmed;
                session.replacing_momo_for_order = null;
                
                await triggerKoraIfMomo(oid);
                
                const { data: sessRows } = await supabase
                    .from('customer_sessions')
                    .select('phase, pending_order_id')
                    .eq('customer_phone', fromNumber)
                    .order('created_at', { ascending: false })
                    .limit(1);
                
                if (sessRows && sessRows[0]) {
                    session.phase = sessRows[0].phase;
                    session.pending_order_id = sessRows[0].pending_order_id;
                }
                
                if (session.phase === PHASES.AWAITING_MOMO_OTP) {
                    reply = '🔐 Enter the OTP sent to your MoMo number here to complete payment.';
                } else {
                    reply = '💳 Payment prompt sent! Please check your phone and enter your MoMo PIN to complete payment 🙏';
                }
                break;
            }
            
            if (!validateGhanaianPhone(msgTrimmed)) {
                reply = "Please enter a valid Ghanaian number (e.g. 0241234567)";
                break;
            }
            
            session.momo_number = msgTrimmed;
            
            setPhase(session, PHASES.CONTACT_PHONE);
            reply = "What number should we call you on?";
            buttons = [
                { id: 'contact_same_wa', title: 'Same as WhatsApp' },
                { id: 'contact_same_momo', title: 'Same as MoMo' },
                { id: 'contact_diff', title: 'Different number' }
            ];
            break;
        }
        
        case PHASES.REGISTRATION_NAME: {
            const name = msgTrimmed;
            if (!name || name.length < 2) {
                reply = "Please enter your full name.";
                break;
            }
            const firstName = name.split(' ').filter(Boolean)[0];
            session.customer_name = name;
            session.customer_first_name = firstName;
            setPhase(session, PHASES.REGISTRATION_EMAIL);
            reply = `Nice name, ${firstName}! 😊\n\nWhat's your email address? (type *skip* to skip)`;
            break;
        }
        
        case PHASES.REGISTRATION_EMAIL: {
            const email = /^skip$/i.test(msgTrimmed) ? null : msgTrimmed;
            
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                reply = "That doesn't look like a valid email. Please try again or type *skip*.";
                break;
            }
            
            const firstName = session.customer_first_name || session.customer_name.split(' ')[0];
            
            await supabase.from('customers').upsert({
                phone: fromNumber,
                full_name: session.customer_name,
                first_name: firstName,
                email: email || null,
                registered_at: new Date().toISOString()
            }, { onConflict: 'phone' });
            
            const { data: businesses } = await supabase
                .from('businesses')
                .select('id, name')
                .eq('is_open', true);
            
            if (!businesses || businesses.length === 0) {
                setPhase(session, PHASES.BROWSING);
                reply = `Welcome, ${firstName}! 👋 You're all set with DelivaGH. We'll let you know when restaurants are available.`;
                break;
            }
            
            if (businesses.length === 1) {
                session.business_id = businesses[0].id;
                session.business_name = businesses[0].name;
                setPhase(session, PHASES.BROWSING);
                reply = `Welcome, ${firstName}! 👋 You're all set.\n\nYou're shopping at *${businesses[0].name}*. Type *menu* to see what we have!`;
                break;
            }
            
            const bizButtons = businesses.slice(0, 3).map(v => ({
                id: `biz_${v.id}`,
                title: v.name.substring(0, 20)
            }));
            await sendInteractiveButtons(fromNumber, `Welcome, ${firstName}! 👋 You're all set.\n\nWhich restaurant would you like to order from?`, bizButtons);
            setPhase(session, PHASES.IDLE);
            reply = null;
            break;
        }
        
        case PHASES.AWAITING_MOMO_OTP: {
            const otp = msgTrimmed.replace(/\D/g, '');
            
            if (!otp || otp.length < 4) {
                reply = "Please enter the OTP sent to your MoMo number.";
                break;
            }
            
            const orderId = session.pending_order_id;
            if (!orderId) {
                reply = "Sorry, I couldn't find your order. Please contact support.";
                setPhase(session, PHASES.IDLE);
                break;
            }
            
            const { data: order } = await supabase
                .from('orders')
                .select('kora_transaction_ref')
                .eq('id', orderId)
                .single();
            
            if (!order?.kora_transaction_ref) {
                reply = "Sorry, something went wrong. Please contact support.";
                setPhase(session, PHASES.IDLE);
                break;
            }
            
            try {
                const authorizeResponse = await axios.post(
                    'https://api.korapay.com/merchant/api/v1/charges/mobile-money/authorize',
                    {
                        reference: order.kora_transaction_ref,
                        token: otp
                    },
                    {
                        headers: {
                            'Authorization': `Bearer ${process.env.KORA_SECRET_KEY}`,
                            'Content-Type': 'application/json'
                        },
                        timeout: 15000
                    }
                );
                
                const authorizeData = authorizeResponse.data.data || authorizeResponse.data;
                const newAuthModel = authorizeData.auth_model;
                
                session.pending_order_id = null;
                setPhase(session, PHASES.ORDER_PLACED);
                
                if (newAuthModel === 'STK_PROMPT') {
                    reply = "✅ OTP accepted! A payment prompt has been sent to your MoMo. Please enter your PIN to complete payment 🙏";
                } else {
                    reply = "✅ OTP submitted! Your payment is being processed 🙏";
                }
            } catch (e) {
                console.error('[active-phase] OTP authorize error:', e.message);
                reply = "❌ That OTP didn't work. Please check and try again, or reply 'cancel' to skip payment.";
            }
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // CONTACT PHONE INPUT
        // ═══════════════════════════════════════════════════════════
        
        case PHASES.CONTACT_PHONE_INPUT: {
            if (!validateGhanaianPhone(msgTrimmed)) {
                reply = "Please enter a valid Ghanaian number.";
                break;
            }
            
            session.contact_phone = msgTrimmed;
            
            // Place order
            const orderResult = await placeOrder(session, fromNumber);
            setPhase(session, PHASES.ORDER_PLACED);
            return orderResult; // Return directly
        }
        
        // ═══════════════════════════════════════════════════════════
        // ITEM QUANTITY
        // ═══════════════════════════════════════════════════════════
        
        case PHASES.ITEM_QTY: {
            const quantity = parseQuantity(msgTrimmed);
            
            if (!quantity) {
                reply = "Please reply with a number (e.g. 1, 2, 3)";
                break;
            }
            
            // Get pending item from session
            if (!session.pending_item) {
                reply = "Sorry, I lost track of which item you wanted. Please select from the menu again.";
                setPhase(session, PHASES.BROWSING);
                break;
            }
            
            const { item_name, item_price } = session.pending_item;
            
            // Check if item already in cart
            const existingIndex = session.cart.findIndex(i => i.item_name === item_name);
            
            if (existingIndex >= 0) {
                // Update quantity (add to existing)
                session.cart[existingIndex].quantity += quantity;
            } else {
                // Add new item
                session.cart.push({
                    item_name,
                    item_price,
                    quantity
                });
            }
            
            // Clear pending item
            session.pending_item = null;
            
            setPhase(session, PHASES.BROWSING);
            
            const summary = buildCartSummary(session.cart);
            reply = `Got it! 🛒\n\n${summary}\n\nType 'menu' to add more or 'checkout' when ready.`;
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // UNEXPECTED PHASE
        // ═══════════════════════════════════════════════════════════
        
        default: {
            const msgL = message.toLowerCase().trim();
            
            // Let these pass through to idle_browsing instead of dead-ending
            const passthroughCommands = ['status', 'hi', 'hello', 'start', 'menu', 'see menu', 'show menu'];
            if (passthroughCommands.includes(msgL)) {
                session.phase = 'idle';
                return { reply: '__PASSTHROUGH__', session };
            }
            
            console.log(`[active-phase] Unexpected phase: ${phase} — passing to idle_browsing`);
            session.phase = PHASES.IDLE;
            return { reply: '__PASSTHROUGH__', session };
        }
    }
    
    return { reply, buttons, session };
}

module.exports = {
    handleActivePhase
};
