/**
 * Order Placement Handler
 * 
 * Handles the final order placement and confirmation.
 */

const supabase = require('./supabase');
const { sendWhatsApp } = require('./whatsappSend');
const { calculateCartTotal } = require('./phaseRouter');

/**
 * Place order and send confirmation
 */
async function placeOrder(session, fromNumber) {
    console.log('[order] Placing order for', session.customer_phone);
    
    const total = calculateCartTotal(session.cart);
    const itemsString = session.cart
        .map(i => `${i.quantity}x ${i.item_name} - GHS ${(i.item_price * i.quantity).toFixed(2)}`)
        .join(', ');
    
    // Look up business_id from businesses table
    const { data: bizLookup } = await supabase
        .from('businesses')
        .select('id')
        .eq('name', session.business_name)
        .maybeSingle();
    
    const business_id = bizLookup?.id || null;
    
    // Fetch delivery fee for this business
    let deliveryFee = 0;
    if (session.delivery_type === 'delivery') {
        const { data: bizSettings } = await supabase
            .from('business_settings')
            .select('delivery_fee')
            .eq('business_name', session.business_name)
            .maybeSingle();
        deliveryFee = parseFloat(bizSettings?.delivery_fee) || 0;
    }
    
    console.log('[order] special_instructions:', session.special_instructions);
    console.log('[order] delivery_fee:', deliveryFee);
    
    // Insert order to Supabase
    const { data: order, error } = await supabase
        .from('orders')
        .insert({
            business_id: business_id,
            business_name: session.business_name,
            customer_phone: session.customer_phone,
            customer_name: session.customer_name,
            contact_phone: session.contact_phone,
            items: itemsString,
            total_amount: total + deliveryFee,
            delivery_type: session.delivery_type,
            delivery_address: session.delivery_address || null,
            momo_number: session.momo_number || null,
            payment_method: session.momo_number ? 'momo' : 'cash',
            payment_status: 'unpaid',
            status: 'pending',
            special_instructions: session.special_instructions || null,
            delivery_fee: deliveryFee
        })
        .select()
        .single();
    
    if (error) {
        console.error('[order] Insert error:', error.message);
        throw error;
    }
    
    console.log('[order] Order placed successfully:', order.id);

    // Fetch vendor contact number
    const { data: biz } = await supabase
        .from('businesses')
        .select('contact_number')
        .eq('name', session.business_name)
        .maybeSingle();

    const contactLine = biz?.contact_number
        ? `\n📞 Need help? Contact ${session.business_name} on *${biz.contact_number}*`
        : '';
    
    // Save to session for next order-again
    session.last_order_items = itemsString;
    session.last_order_total = total;
    session.last_order_name = session.customer_name;
    session.order_id = order.id;
    
    // Build these BEFORE clearing session
    const paymentLine = session.momo_number
        ? `💳 MoMo: ${session.momo_number}`
        : session.delivery_type === 'pickup'
            ? '💵 Pay on Pickup'
            : '💵 Pay on Delivery';
    
    const addressLine = session.delivery_type === 'delivery'
        ? `📍 ${session.delivery_address}`
        : '🏪 Pickup';
    
    // Build note line BEFORE clearing session
    const noteLine = session.special_instructions 
        ? `📝 Note: ${session.special_instructions}\n` 
        : '';
    
    // Clear checkout state but keep identity
    session.cart = [];
    session.delivery_type = null;
    session.delivery_address = null;
    session.momo_number = null;
    session.contact_phone = null;
    session.pending_item = null;
    session.special_instructions = null;
    session.phase = 'idle';
    
    const confirmMsg = 
        `✅ Order placed! Here's your summary:\n\n` +
        `${itemsString}\n` +
        `${noteLine}` +
        (deliveryFee > 0 ? `� Delivery fee: GHS ${deliveryFee.toFixed(2)}\n` : '') +
        `�💰 Total: GHS ${(total + deliveryFee).toFixed(2)}\n` +
        `${addressLine}\n` +
        `${paymentLine}` +
        `${contactLine}\n\n` +
        `We'll notify you when ${session.business_name} confirms your order. ` +
        `Reply 'status' to check anytime.`;
    
    const cancelButtons = [
        { id: `cancel_order_${order.id}`, title: 'Cancel Order' }
    ];
    
    return { reply: confirmMsg, buttons: cancelButtons, session, order };
}

/**
 * Check for active orders (for blocking)
 */
async function checkActiveOrder(phoneNumber, businessName) {
    const { data: activeOrders } = await supabase
        .from('orders')
        .select('id, status, items, total_amount, created_at')
        .eq('customer_phone', phoneNumber)
        .eq('business_name', businessName)
        .in('status', ['pending', 'confirmed', 'preparing', 'ready'])
        .order('created_at', { ascending: false })
        .limit(1);
    
    return activeOrders && activeOrders.length > 0 ? activeOrders[0] : null;
}

module.exports = {
    placeOrder,
    checkActiveOrder
};
