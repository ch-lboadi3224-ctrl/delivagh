/**
 * Order Placement Handler
 * 
 * Handles the final order placement and confirmation.
 */

const supabase = require('./supabase');
const { calculateCartTotal } = require('./phaseRouter');

/**
 * Place order and send confirmation
 */
function isBusinessOpen(settings) {
    if (!settings) return true;
    if (settings.is_open === false) return false; // not set yet counts as open, as the dashboard shows it
    if (!settings.open_time || !settings.close_time) return true;
    const ghanaTime = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Accra' }));
    const currentMinutes = ghanaTime.getHours() * 60 + ghanaTime.getMinutes();
    const [openH, openM] = settings.open_time.split(':').map(Number);
    const [closeH, closeM] = settings.close_time.split(':').map(Number);
    const openMinutes = openH * 60 + openM;
    const closeMinutes = closeH * 60 + closeM;
    if (closeMinutes < openMinutes) return currentMinutes >= openMinutes || currentMinutes < closeMinutes;
    return currentMinutes >= openMinutes && currentMinutes < closeMinutes;
}

/** "08:00 - 22:00", or null when the vendor has not set hours. */
function openingHoursText(settings) {
    if (!settings?.open_time || !settings?.close_time) return null;
    return `${String(settings.open_time).slice(0, 5)} - ${String(settings.close_time).slice(0, 5)}`;
}

const BLOCKED_STATUSES = new Set(['suspended', 'rejected']);

/**
 * A message for the customer when the shop can't take orders (suspended by the
 * admin, or closed), or null when it can. Customers who picked the shop before
 * it was suspended still have a session, so this is checked at checkout and
 * again when the order is placed.
 */
async function closedNotice(businessName) {
    const [{ data }, { data: biz }] = await Promise.all([
        supabase.from('business_settings')
            .select('is_open, open_time, close_time')
            .eq('business_name', businessName)
            .maybeSingle(),
        supabase.from('businesses')
            .select('status')
            .eq('name', businessName)
            .maybeSingle(),
    ]);
    if (BLOCKED_STATUSES.has(String(biz?.status || '').toLowerCase())) {
        return `Sorry, *${businessName}* isn't taking orders on DelivaGH right now, so this order can't go through. 🙏`;
    }
    if (isBusinessOpen(data)) return null;
    const hours = openingHoursText(data);
    return `Sorry, *${businessName}* is closed right now 🔒 and can't take orders.` +
        (hours ? ` Opening hours: ${hours}.` : '') +
        ` Your cart is saved — type *checkout* when they're open.`;
}

async function placeOrder(session) {
    console.log('[order] Placing order for', session.customer_phone);

    // The shop may have closed while the customer was checking out
    const closed = await closedNotice(session.business_name);
    if (closed) {
        session.phase = 'browsing';
        return { reply: closed, buttons: null, session, order: null };
    }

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
        (deliveryFee > 0 ? `🚚 Delivery fee: GHS ${deliveryFee.toFixed(2)}\n` : '') +
        `💰 Total: GHS ${(total + deliveryFee).toFixed(2)}\n` +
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
const ACTIVE_STATUSES = ['pending', 'confirmed', 'preparing', 'ready'];

// A customer can cancel until the vendor starts preparing, and never once it is paid
// (a paid order needs the vendor to arrange a refund).
const CANCELLABLE_STATUSES = ['pending', 'confirmed'];

function canCustomerCancel(order) {
    return !!order && CANCELLABLE_STATUSES.includes(order.status) && order.payment_status !== 'paid';
}

/** The customer's active orders at this business, newest first. */
async function getActiveOrders(phoneNumber, businessName) {
    const { data } = await supabase
        .from('orders')
        .select('id, status, items, total_amount, payment_status, delivery_type, created_at')
        .eq('customer_phone', phoneNumber)
        .eq('business_name', businessName)
        .in('status', ACTIVE_STATUSES)
        .order('created_at', { ascending: false })
        .limit(5);
    return data || [];
}

async function checkActiveOrder(phoneNumber, businessName) {
    const orders = await getActiveOrders(phoneNumber, businessName);
    return orders[0] || null;
}

/**
 * Cancel on the customer's behalf. The update only applies while the order is
 * still cancellable, so a vendor moving it to "preparing" at the same moment wins.
 */
async function cancelOrderForCustomer(orderId) {
    const { data } = await supabase
        .from('orders')
        .update({ status: 'cancelled', cancelled_by: 'customer' })
        .eq('id', orderId)
        .in('status', CANCELLABLE_STATUSES)
        .neq('payment_status', 'paid')
        .select('id');
    return !!(data && data.length);
}

const shortOrderId = (order) => String(order.id).substring(0, 8).toUpperCase();
const money = (n) => (parseFloat(n) || 0).toFixed(2);

/** "Please contact Ama's Kitchen on *0244…*." (or without a number if none is set) */
async function vendorContactLine(businessName) {
    let biz = null;
    for (const col of ['name', 'business_name']) {
        const { data } = await supabase.from('businesses').select('*').eq(col, businessName).maybeSingle();
        if (data) { biz = data; break; }
    }
    const phone = biz?.contact_number || biz?.phone;
    return phone
        ? `Please contact *${businessName}* on *${phone}*.`
        : `Please contact *${businessName}* directly.`;
}

/** Why an order can no longer be cancelled, plus how to reach the vendor. */
async function tooLateToCancelText(order, businessName) {
    const stage = order.status === 'ready'
        ? (order.delivery_type === 'delivery' ? 'on its way' : 'ready')
        : 'being prepared';
    const why = order.payment_status === 'paid' && CANCELLABLE_STATUSES.includes(order.status)
        ? `Your order #${shortOrderId(order)} is already paid, so it can't be cancelled here.`
        : `Your order #${shortOrderId(order)} is already ${stage}, so it's too late to cancel it.`;
    return `${why} ${await vendorContactLine(businessName)}`;
}

/** One order's status, formatted the same everywhere. */
function formatOrderStatus(order) {
    return `📦 Order #${shortOrderId(order)}: *${String(order.status).toUpperCase()}*\n${order.items}\nTotal: GHS ${money(order.total_amount)}`;
}

/** Status of all active orders, or null when there are none. */
function formatActiveOrders(orders) {
    if (!orders.length) return null;
    return orders.map(formatOrderStatus).join('\n\n') + "\n\nWe'll notify you when it's ready!";
}

module.exports = {
    isBusinessOpen,
    openingHoursText,
    closedNotice,
    placeOrder,
    checkActiveOrder,
    getActiveOrders,
    canCustomerCancel,
    cancelOrderForCustomer,
    tooLateToCancelText,
    vendorContactLine,
    formatActiveOrders,
    shortOrderId,
};
