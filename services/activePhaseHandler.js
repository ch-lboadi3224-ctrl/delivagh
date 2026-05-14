/**
 * Active Phase Handler
 * 
 * Handles free-text input when bot is mid-flow (not idle/browsing/name_confirm).
 * Only runs when phase is in an active checkout state.
 */

const { setPhase, PHASES, validateGhanaianPhone, parseQuantity, buildCartSummary } = require('./phaseRouter');
const { sendInteractiveButtons } = require('./whatsappHelpers');
const { placeOrder } = require('./orderHandler');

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
            const address = msgTrimmed;
            
            if (!address || address.length === 0) {
                reply = "Please type your delivery address.";
                break;
            }
            
            // Accept ANY non-empty string as address
            session.delivery_address = address;
            
            setPhase(session, PHASES.PAYMENT_METHOD);
            reply = `Got it — delivery to ${address}. How would you like to pay?`;
            buttons = [
                { id: 'pay_momo', title: 'MoMo' },
                { id: 'pay_cash', title: session.delivery_type === 'delivery' ? 'Pay on Delivery' : 'Pay on Pickup' }
            ];
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // MOMO NUMBER INPUT
        // ═══════════════════════════════════════════════════════════
        
        case PHASES.MOMO_NUMBER_INPUT: {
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
        // NAME CONFIRM
        // ═══════════════════════════════════════════════════════════
        
        case PHASES.NAME_CONFIRM: {
            const msgLower = msgTrimmed.toLowerCase();
            
            if (msgLower === 'yes' || /^(yes+|yeah+|yep+|yh|y|sure|correct|right|ok+|okay|same)$/i.test(msgLower)) {
                // Confirmed existing name
                const name = session.customer_name;
                
                // Check for order-again opportunity
                if (session.last_order_items && session.last_order_total) {
                    const greeting = `Welcome back, ${name}! 👋 Want the same as last time?\n\n${session.last_order_items}\nTotal: GHS ${session.last_order_total}`;
                    
                    buttons = [
                        { id: 'order_again_yes', title: 'Yes, same order' },
                        { id: 'order_again_no', title: 'No, see menu' }
                    ];
                    
                    reply = greeting;
                } else {
                    reply = `Welcome back, ${name}! 👋\n\nType 'menu' to see what we have!`;
                    setPhase(session, PHASES.IDLE);
                }
            } else {
                // New name provided
                session.customer_name = msgTrimmed;
                reply = `Nice to meet you, ${msgTrimmed}! 👋\n\nType 'menu' to see what we have!`;
                setPhase(session, PHASES.IDLE);
            }
            break;
        }
        
        // ═══════════════════════════════════════════════════════════
        // UNEXPECTED PHASE
        // ═══════════════════════════════════════════════════════════
        
        default: {
            console.log(`[active-phase] Unexpected phase: ${phase}`);
            // Re-send appropriate prompt for current phase
            reply = "Sorry, I didn't understand that. Please try again.";
        }
    }
    
    return { reply, buttons, session };
}

module.exports = {
    handleActivePhase
};
