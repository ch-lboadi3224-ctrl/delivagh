// WhatsApp messages sent to a customer when the vendor changes their order.
// Used by /whatsapp/notify and by the vendor API (routes/vendorApi.js).
const supabase = require('./supabase');
const { sendWhatsApp, withSender } = require('./whatsappSend');
const { getProfile } = require('./businessProfile');

const ORDER_STATUSES = ['pending', 'confirmed', 'preparing', 'ready', 'delivered', 'rejected'];

// Business names owned by a logged-in vendor (by auth user id).
async function getVendorBusinessNames(userId) {
    if (!userId) return [];
    const { data } = await supabase
        .from('businesses')
        .select('name')
        .eq('user_id', userId);
    return (data || [])
        .map(b => (b.name || '').trim())
        .filter(Boolean);
}

// Load an order only if it belongs to one of the vendor's businesses.
async function getOwnedOrder(userId, orderId, columns = '*') {
    if (!userId || !orderId) return null;
    const owned = await getVendorBusinessNames(userId);
    if (!owned.length) return null;
    const { data } = await supabase.from('orders').select(columns).eq('id', orderId).maybeSingle();
    if (!data || !owned.includes(String(data.business_name || '').trim())) return null;
    return data;
}

const shortId = id => String(id).substring(0, 8).toUpperCase();

/**
 * Tell the customer their order moved to `status`. The phone number and
 * delivery type always come from the order itself.
 * Returns { success: true } or { success: false, error }.
 */
// Customer messages about an order go out from the shop's own number when it has one.
async function sendOrderStatusNotice(orderId, status) {
    const { data: o } = await supabase.from('orders').select('business_name').eq('id', orderId).maybeSingle();
    const { senderForBusiness } = require('./whatsappAccounts');
    const sender = o?.business_name ? await senderForBusiness(o.business_name).catch(() => null) : null;
    return withSender(sender, () => sendOrderStatusNoticeAs(orderId, status));
}

async function sendOrderStatusNoticeAs(orderId, status) {
    const { data: base } = await supabase
        .from('orders')
        .select('business_name, customer_phone, delivery_type')
        .eq('id', orderId)
        .maybeSingle();
    if (!base) return { success: false, error: 'Order not found' };
    const orderBusiness = base.business_name;
    const customerPhone = base.customer_phone || '';
    const deliveryType = base.delivery_type || '';
    if (!customerPhone) return { success: false, error: 'Order has no customer phone' };

    // Wording depends on the kind of shop ("being prepared" vs "being packed")
    const profile = await getProfile(orderBusiness);
    let message = '';
    console.log('notifyCustomer called:', { customerPhone, orderId, status, deliveryType });

    if (status === 'confirmed') {
        try {
            const { data: order } = await supabase
                .from('orders')
                .select('total_amount, id, payment_method, momo_number, business_name, payment_status')
                .eq('id', orderId)
                .single();

            const totalAmount = order?.total_amount || 0;
            const paymentMethod = order?.payment_method || 'cash';
            const businessName = order?.business_name || '';

            let vendorContact = '';
            try {
                const { data: bizData } = await supabase
                    .from('businesses')
                    .select('contact_number')
                    .eq('name', businessName)
                    .maybeSingle();
                if (bizData?.contact_number) {
                    vendorContact = '\n📞 Vendor: ' + String(bizData.contact_number).trim();
                }
            } catch (e) {
                console.log('[order-confirm] Could not fetch vendor contact:', e.message);
            }

            if (paymentMethod === 'cash') {
                message = 'Your order has been accepted! 🎉\n\nPlease have GHS ' + totalAmount.toFixed(2) + ' ready on ' + (deliveryType === 'pickup' ? 'pickup' : 'delivery') + '. We\'ll keep you updated!' + vendorContact;
            } else if (paymentMethod === 'momo') {
                const { data: orderData } = await supabase
                    .from('orders')
                    .select('momo_number, momo_network, total_amount, delivery_type')
                    .eq('id', orderId)
                    .single();

                const savedMomo = orderData?.momo_number;
                const total = parseFloat(orderData?.total_amount != null ? orderData.total_amount : totalAmount).toFixed(2);
                const momoDisplay = savedMomo ? String(savedMomo).replace(/\D/g, '').slice(-4) : null;

                const { sendInteractiveButtons } = require('./whatsappHelpers');

                await supabase
                    .from('customer_sessions')
                    .update({
                        phase: 'awaiting_momo_confirm',
                        pending_order_id: orderId
                    })
                    .eq('customer_phone', customerPhone);

                const confirmText = savedMomo && momoDisplay
                    ? `✅ Your order has been confirmed! 🎉\n\nReady to pay *GHS ${total}* via MoMo?\n\nWe'll send a prompt to your number ending in *${momoDisplay}*`
                    : `✅ Your order has been confirmed! 🎉\n\nReady to pay *GHS ${total}* via MoMo?\n\nWe'll send a payment prompt to the MoMo number on your order.`;

                await sendInteractiveButtons(customerPhone, confirmText, [
                    { id: 'momo_pay_confirm_yes', title: 'Yes, send prompt' },
                    { id: 'momo_pay_use_different', title: 'Use different number' }
                ]);
                return { success: true };
            } else {
                message = 'DelivaGH: Your order #' + shortId(orderId) + ' has been confirmed! We are now preparing your order.' + vendorContact;
            }
        } catch (e) {
            console.log('Payment gen error:', e.message);
            message = 'DelivaGH: Your order #' + shortId(orderId) + ' has been confirmed! We are now preparing your order.';
        }
    } else if (status === 'preparing') {
        message = 'DelivaGH: Your order #' + shortId(orderId) + ' ' + profile.preparingText;
    } else if (status === 'ready') {
        message = deliveryType === 'pickup'
            ? 'DelivaGH: Your order #' + shortId(orderId) + ' is READY for pickup! 🎉 Please come collect your order.'
            : 'DelivaGH: Your order #' + shortId(orderId) + ' is on the way! 🛵 Your rider is heading to you now.';
    } else if (status === 'delivered') {
        await supabase.from('orders').update({ delivered_at: new Date().toISOString() }).eq('id', orderId);
        message = deliveryType === 'pickup'
            ? 'DelivaGH: Thank you for picking up order #' + shortId(orderId) + '! 😊 We hope you enjoy it.'
            : 'DelivaGH: Your order #' + shortId(orderId) + ' ' + profile.deliveredText;
    } else if (status === 'rejected') {
        message = 'DelivaGH: Sorry, your order #' + shortId(orderId) + ' could not be accepted at this time. 😔 Please try again or contact the business directly.';
    } else if (status === 'paid') {
        message = '✅ Payment received for order #' + shortId(orderId) + '. Thank you! 🎉';
    }

    if (!message) return { success: true, skipped: true };
    try {
        await sendWhatsApp(customerPhone, message);
        return { success: true };
    } catch (e) {
        console.log('notifyCustomer sendWhatsApp error:', { status, orderId, deliveryType, customerPhone, error: e?.message || e });
        return { success: false, error: e?.message || 'sendWhatsApp failed' };
    }
}

module.exports = { ORDER_STATUSES, getVendorBusinessNames, getOwnedOrder, sendOrderStatusNotice };
