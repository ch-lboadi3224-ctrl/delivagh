/**
 * Button Payload Handler
 * 
 * Handles all interactive button responses.
 * Button IDs follow pattern: ai_btn_{index}_{slug}
 */

const supabase = require('./supabase');
const { setPhase, PHASES, buildCartSummary } = require('./phaseRouter');
const { placeOrder, getActiveOrders, canCustomerCancel, cancelOrderForCustomer, tooLateToCancelText, formatActiveOrders } = require('./orderHandler');
const { getProfile } = require('./businessProfile');

async function buildPaymentButtons(businessName) {
    const { data: bizSettings } = await supabase
        .from('business_settings')
        .select('pay_directly_enabled, pay_online_enabled')
        .eq('business_name', businessName)
        .maybeSingle();

    const momoOn = bizSettings?.pay_online_enabled !== false;
    const cashOn = bizSettings?.pay_directly_enabled !== false;

    const buttons = [];
    if (momoOn) buttons.push({ id: 'pay_momo', title: 'MoMo' });
    if (cashOn) buttons.push({ id: 'pay_cash', title: 'Pay on Delivery' });

    // Fallback: if both disabled somehow, default to cash
    if (buttons.length === 0) buttons.push({ id: 'pay_cash', title: 'Pay on Delivery' });

    return buttons;
}

function substitutionButtons() {
    return [
        { id: 'sub_similar', title: 'Similar item' },
        { id: 'sub_skip', title: 'Skip it' },
        { id: 'sub_call', title: 'Call me' }
    ];
}

/**
 * Ask pickup or delivery, skipping the choice when the vendor offers only one.
 */
async function askDeliveryType(session) {
    setPhase(session, PHASES.DELIVERY_TYPE);

    const { data: bizSettings } = await supabase
        .from('business_settings')
        .select('delivery_enabled, pickup_enabled')
        .eq('business_name', session.business_name)
        .maybeSingle();

    const deliveryOn = bizSettings?.delivery_enabled !== false;
    const pickupOn = bizSettings?.pickup_enabled !== false;

    if (!deliveryOn && !pickupOn) {
        setPhase(session, PHASES.BROWSING);
        return { reply: "Sorry, we're not accepting orders right now. Please check back later.", buttons: null, session };
    }

    if (deliveryOn && !pickupOn) {
        // Only delivery available — skip the choice, go straight to address
        session.delivery_type = 'delivery';
        setPhase(session, PHASES.ADDRESS);
        return { reply: "We only offer delivery right now. What's your delivery address?", buttons: null, session };
    }

    if (pickupOn && !deliveryOn) {
        // Only pickup available — skip the choice, go straight to payment
        session.delivery_type = 'pickup';
        setPhase(session, PHASES.PAYMENT_METHOD);
        const payButtons = (await buildPaymentButtons(session.business_name))
            .map(b => b.id === 'pay_cash' ? { ...b, title: 'Pay on Pickup' } : b);
        return { reply: "We're only doing pickups right now. How would you like to pay?", buttons: payButtons, session };
    }

    // Both enabled — show choice
    return {
        reply: 'Great! How would you like to receive your order?',
        buttons: [
            { id: 'pickup', title: 'Pickup' },
            { id: 'delivery', title: 'Delivery' }
        ],
        session
    };
}

const SUBSTITUTION_NOTES = {
    sub_similar: 'If out of stock: replace with a similar item',
    sub_skip: 'If out of stock: skip the item',
    sub_call: 'If out of stock: call me first'
};

/**
 * Parse button payload to extract slug
 */
function parseButtonPayload(payload) {
    // Format: ai_btn_{index}_{slug}
    const match = payload.match(/^ai_btn_\d+_(.+)$/);
    return match ? match[1] : payload;
}

/**
 * Parse last_order_items string into cart array
 * Format: "1x Water - GHS 1.00, 2x Kelewele - GHS 15.00"
 */
function parseLastOrderItems(lastOrderItems) {
    const items = [];
    
    // Split by newline or comma
    const lines = lastOrderItems.split(/[\n,]/).map(l => l.trim()).filter(Boolean);
    
    for (const line of lines) {
        // Match: "1x Water - GHS 1.00" or "1x Water - GHS 1.00"
        const match = line.match(/(\d+)x\s+([^-]+)\s+-\s+GHS\s+([\d.]+)/);
        if (match) {
            const quantity = parseInt(match[1]);
            const item_name = match[2].trim();
            const totalPrice = parseFloat(match[3]);
            const item_price = totalPrice / quantity;
            
            items.push({
                item_name,
                item_price,
                quantity
            });
        }
    }
    
    return items;
}

/**
 * Main button handler
 */
async function handleButtonPayload(session, payload) {
    const slug = parseButtonPayload(payload);
    console.log(`[button] Handling slug: ${slug}`);
    
    let reply = null;
    let buttons = null;
    
    // Handle order-specific cancel button (cancel_order_[orderId])
    if (slug.startsWith('cancel_order_')) {
        const orderId = slug.slice('cancel_order_'.length);
        
        const { data: order } = await supabase
            .from('orders')
            .select('id, status, customer_phone, business_name, payment_status, delivery_type')
            .eq('id', orderId)
            .single();

        if (!order || order.customer_phone !== session.customer_phone) {
            return { reply: null, buttons: null, session };
        }

        if (order.status === 'cancelled') {
            return { reply: 'That order is already cancelled.', buttons: null, session };
        }

        // Until the vendor starts preparing (and only if unpaid); the update re-checks
        // the status, so a vendor starting it at the same moment wins.
        if (canCustomerCancel(order) && await cancelOrderForCustomer(order.id)) {
            // Keep any cart the customer is building.
            setPhase(session, session.cart?.length ? PHASES.BROWSING : PHASES.IDLE);
            return { reply: "Your order has been cancelled. If you change your mind, feel free to order again!", buttons: null, session };
        }

        const { data: latest } = await supabase
            .from('orders')
            .select('id, status, payment_status, delivery_type')
            .eq('id', order.id)
            .single();
        return { reply: await tooLateToCancelText(latest || order, order.business_name), buttons: null, session };
    }
    
    switch (slug) {
        // ═══════════════════════════════════════════════════════════
        // IN-CHAT REGISTRATION
        // ═══════════════════════════════════════════════════════════
        
        case 'register_new_user': {
            setPhase(session, PHASES.REGISTRATION_NAME);
            reply = "What's your full name? 😊";
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // ORDER AGAIN FLOW
        // ═══════════════════════════════════════════════════════════
        
        case 'yes_same_order':
        case 'order_again_yes': {
            // Rebuild cart from last_order_items
            if (!session.last_order_items) {
                reply = "Sorry, I couldn't find your previous order. Type 'menu' to browse.";
                setPhase(session, PHASES.BROWSING);
                break;
            }
            
            const cartItems = parseLastOrderItems(session.last_order_items);
            
            if (cartItems.length === 0) {
                reply = "Sorry, I couldn't parse your previous order. Type 'menu' to browse.";
                setPhase(session, PHASES.BROWSING);
                break;
            }
            
            // Save to session cart
            session.cart = cartItems;
            
            // Go to checkout_confirm
            setPhase(session, PHASES.CHECKOUT_CONFIRM);
            
            const summary = buildCartSummary(cartItems);
            
            reply = `Perfect! 🛒\n\nOrder summary:\n${summary}\n\nLooks good?`;
            buttons = [
                { id: 'confirm_order', title: 'Confirm Order' },
                { id: 'change_items', title: 'Change Items' },
                { id: 'cancel_order', title: 'Cancel' }
            ];
            break;
        }
        
        case 'order_again_no': {
            setPhase(session, PHASES.BROWSING);
            reply = 'Type *menu* to see what we have!';
            break;
        }
        
        case 'no_see_menu': {
            setPhase(session, PHASES.BROWSING);
            reply = '[SEND_MENU]'; // Special marker to send menu list
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // POST-ORDER MOMO CONFIRM (vendor accepted — customer confirms number)
        // ═══════════════════════════════════════════════════════════
        
        case 'momo_pay_confirm_yes': {
            const orderId = session.pending_order_id;
            if (!orderId) {
                reply = "Sorry, I couldn't find your order. Please contact support.";
                break;
            }
            
            const { triggerKoraIfMomo } = require('../utils/koraHelper');
            
            setPhase(session, PHASES.ORDER_PLACED);
            session.pending_order_id = null;
            
            require('./runtime').background(triggerKoraIfMomo(orderId).catch(e =>
                console.error('[button] Kora trigger error:', e.message)
            ));
            
            break;
        }
        
        case 'momo_pay_use_different': {
            setPhase(session, PHASES.MOMO_NUMBER_INPUT);
            session.replacing_momo_for_order = session.pending_order_id;
            session.pending_order_id = null;
            reply = "Please enter the MoMo number you'd like to use for payment:";
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // CHECKOUT CONFIRM
        // ═══════════════════════════════════════════════════════════
        
        case 'confirm_checkout':
        case 'confirm_order':
        case 'checkout_confirm_yes': {
            // Grocery-type shops ask what to do about out-of-stock items first
            if ((await getProfile(session.business_name)).askSubstitution) {
                setPhase(session, PHASES.SUBSTITUTION);
                return { reply: 'If an item is out of stock, what should we do?', buttons: substitutionButtons(), session };
            }
            return askDeliveryType(session);
        }

        case 'sub_similar':
        case 'sub_skip':
        case 'sub_call': {
            const note = SUBSTITUTION_NOTES[slug];
            const others = String(session.special_instructions || '').split('; ').filter(n => n && !n.startsWith('If out of stock:'));
            session.special_instructions = [...others, note].join('; ');
            return askDeliveryType(session);
        }
        
        case 'checkout_confirm_no': {
            setPhase(session, PHASES.BROWSING);
            reply = "No problem! Type *menu* to keep browsing or add more items.";
            break;
        }

        case 'keep_cart': {
            setPhase(session, PHASES.BROWSING);
            reply = "No problem — your cart is still here. Add more items, or type *checkout* when you're ready.";
            break;
        }

        // Handled by the conversation engine (it owns checkout and session reset).
        case 'go_checkout':
            return { reply: '[CHECKOUT]', buttons: null, session };

        case 'start_over':
            return { reply: '[START_OVER]', buttons: null, session };
        
        case 'change_items': {
            session.cart = [];
            session.special_instructions = null;
            session.pending_item = null;
            setPhase(session, PHASES.BROWSING);
            return { reply: '[SEND_MENU]', cartCleared: true, buttons: null, session };
        }
        
        case 'no_special_instructions': {
            // Keep notes already given for earlier items
            session.pending_item = null;
            setPhase(session, PHASES.BROWSING);
            return { 
                reply: `No problem! Type *menu* to keep browsing or *checkout* when ready.`,
                session 
            };
        }
        
        case 'add_special_instructions': {
            setPhase(session, PHASES.SPECIAL_INSTRUCTIONS);
            return {
                reply: (await getProfile(session.business_name)).notePrompt,
                session
            };
        }
        
        case 'cancel_order': {
            session.cart = [];
            session.special_instructions = null;
            session.pending_item = null;
            session.delivery_type = null;
            session.delivery_address = null;
            session.momo_number = null;
            session.contact_phone = null;
            setPhase(session, PHASES.IDLE);
            // Only the cart is cleared here; placed orders are cancelled with cancel_order_<id>.
            reply = "Okay, cancelled — your cart is now empty. Type 'menu' to start a new order.";
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // DELIVERY TYPE
        // ═══════════════════════════════════════════════════════════
        
        case 'pickup': {
            const { data: bizSettings } = await supabase
                .from('business_settings')
                .select('delivery_enabled, pickup_enabled')
                .eq('business_name', session.business_name)
                .maybeSingle();

            if (bizSettings?.pickup_enabled === false) {
                const deliveryOn = bizSettings?.delivery_enabled !== false;
                reply = "Sorry, we're not doing pickups right now — delivery only! 🙏";
                if (deliveryOn) {
                    buttons = [{ id: 'delivery', title: 'Delivery' }];
                }
                break;
            }

            session.delivery_type = 'pickup';
            setPhase(session, PHASES.PAYMENT_METHOD);
            reply = 'How would you like to pay?';
            buttons = await buildPaymentButtons(session.business_name);
            buttons = buttons.map(b => b.id === 'pay_cash' ? { ...b, title: 'Pay on Pickup' } : b);
            break;
        }
        
        case 'delivery': {
            const { data: bizSettings } = await supabase
                .from('business_settings')
                .select('delivery_enabled, pickup_enabled')
                .eq('business_name', session.business_name)
                .maybeSingle();

            if (bizSettings?.delivery_enabled === false) {
                const pickupOn = bizSettings?.pickup_enabled !== false;
                reply = "Sorry, we're not doing deliveries right now — pickup only! 🙏";
                if (pickupOn) {
                    buttons = [{ id: 'pickup', title: 'Pickup' }];
                }
                // Don't change phase — stay on DELIVERY_TYPE
                break;
            }

            session.delivery_type = 'delivery';
            setPhase(session, PHASES.ADDRESS);
            reply = "What's your delivery address?";
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // PAYMENT METHOD
        // ═══════════════════════════════════════════════════════════
        
        case 'pay_momo': {
            setPhase(session, PHASES.MOMO_NUMBER);
            reply = "What's your MoMo number?";
            buttons = [
                { id: 'momo_same', title: 'Same as WhatsApp' },
                { id: 'momo_diff', title: 'Different number' }
            ];
            break;
        }
        
        case 'pay_cash': {
            session.momo_number = null;
            setPhase(session, PHASES.CONTACT_PHONE);
            reply = 'What number should we call you on?';
            buttons = [
                { id: 'contact_same_wa', title: 'Same as WhatsApp' },
                { id: 'contact_diff', title: 'Different number' }
            ];
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // MOMO NUMBER
        // ═══════════════════════════════════════════════════════════
        
        case 'momo_same': {
            // Strip 'whatsapp:+' prefix, keep digits
            const digits = session.customer_phone.replace(/^whatsapp:\+?/, '').replace(/\D/g, '');
            session.momo_number = digits;
            
            setPhase(session, PHASES.CONTACT_PHONE);
            reply = 'What number should we call you on?';
            buttons = [
                { id: 'contact_same_wa', title: 'Same as WhatsApp' },
                { id: 'contact_same_momo', title: 'Same as MoMo' },
                { id: 'contact_diff', title: 'Different number' }
            ];
            break;
        }
        
        case 'momo_diff': {
            setPhase(session, PHASES.MOMO_NUMBER_INPUT);
            reply = "What's your MoMo number? (e.g. 0241234567)";
            // NO buttons - expecting free text
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // CONTACT PHONE
        // ═══════════════════════════════════════════════════════════
        
        case 'contact_same_wa': {
            const digits = session.customer_phone.replace(/^whatsapp:\+?/, '').replace(/\D/g, '');
            session.contact_phone = digits;
            
            // Place order
            const orderResult = await placeOrder(session);
            setPhase(session, orderResult.order ? PHASES.ORDER_PLACED : PHASES.BROWSING);
            return orderResult; // Return directly (includes reply)
        }
        
        case 'contact_same_momo': {
            session.contact_phone = session.momo_number;
            
            // Place order
            const orderResult = await placeOrder(session);
            setPhase(session, orderResult.order ? PHASES.ORDER_PLACED : PHASES.BROWSING);
            return orderResult;
        }
        
        case 'contact_diff': {
            setPhase(session, PHASES.CONTACT_PHONE_INPUT);
            reply = "What number should we call you on? (e.g. 0241234567)";
            // NO buttons - expecting free text
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // ACTIVE ORDER BLOCK
        // ═══════════════════════════════════════════════════════════
        
        case 'keep_order': {
            setPhase(session, PHASES.BROWSING);
            reply = "No problem! Your order is still active. Reply 'status' to check it anytime.";
            break;
        }
        
        case 'check_status': {
            reply = formatActiveOrders(await getActiveOrders(session.customer_phone, session.business_name))
                || "You have no active orders right now. Type *menu* to order!";
            // Don't change phase
            break;
        }

        case 'cancel_and_reorder': {
            // No longer offered (customers may now order again without cancelling),
            // but older chats still have this button.
            const orders = await getActiveOrders(session.customer_phone, session.business_name);
            if (orders.length > 0) {
                const target = orders.find(canCustomerCancel);
                if (!target || !(await cancelOrderForCustomer(target.id))) {
                    reply = await tooLateToCancelText(orders[0], session.business_name);
                    break;
                }
            }

            // Clear cart and go to browsing
            session.cart = [];
            setPhase(session, PHASES.BROWSING);
            reply = '[SEND_MENU]';
            break;
        }
        
        default: {
            // Check if it's a business selection slug
            if (slug.startsWith('biz_')) {
                // User is selecting a business - this should create a new session
                // Return a special marker to indicate business selection
                return { reply: '[BUSINESS_SELECTION]', buttons: null, session, businessSlug: slug };
            }

            // Pay via link — send the stored payment link
            if (slug === 'pay_via_link') {
                const { data: order } = await supabase
                    .from('orders')
                    .select('payment_link, total_amount, business_name')
                    .eq('customer_phone', session.customer_phone)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();

                if (order?.payment_link) {
                    reply = `💳 Click the link below to complete your payment of *GHS ${parseFloat(order.total_amount).toFixed(2)}*:\n\n${order.payment_link}`;
                } else {
                    reply = "Sorry, the payment link isn't available. Please contact the vendor directly.";
                }
                break;
            }

            // Pay on delivery/pickup — customer chooses cash
            if (slug.startsWith('pay_on_delivery_')) {
                const oid = slug.replace('pay_on_delivery_', '');
                // Only the customer who placed the order can switch it to cash,
                // and never once it has been paid.
                const { data: owned } = await supabase
                    .from('orders')
                    .select('id, payment_status')
                    .eq('id', oid)
                    .eq('customer_phone', session.customer_phone)
                    .maybeSingle();
                if (!owned) {
                    reply = "Sorry, I couldn't find that order. Please contact the vendor directly.";
                    break;
                }
                if (owned.payment_status === 'paid') {
                    reply = '✅ This order is already paid. Thank you!';
                    break;
                }
                await supabase
                    .from('orders')
                    .update({ payment_method: 'cash', payment_status: 'unpaid' })
                    .eq('id', oid)
                    .eq('customer_phone', session.customer_phone);

                const { data: order } = await supabase
                    .from('orders')
                    .select('delivery_type, business_name, contact_number')
                    .eq('id', oid)
                    .maybeSingle();

                const { data: biz } = await supabase
                    .from('businesses')
                    .select('contact_number')
                    .eq('name', order?.business_name)
                    .maybeSingle();

                const contactLine = biz?.contact_number
                    ? `\n\n📞 Vendor contact: ${biz.contact_number}`
                    : '';

                reply = `✅ Got it! You'll pay on ${order?.delivery_type === 'pickup' ? 'pickup' : 'delivery'}.${contactLine}`;
                break;
            }
            
            console.log(`[button] Unknown slug: ${slug}`);
            reply = "Sorry, I didn't understand that. Please try again.";
        }
    }
    
    return { reply, buttons, session };
}

module.exports = {
    handleButtonPayload,
    parseLastOrderItems,
    buildPaymentButtons,
    substitutionButtons
};
