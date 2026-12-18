const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const supabase = require('../services/supabase');
const { sendWhatsApp, withSender } = require('../services/whatsappSend');
const runtime = require('../services/runtime');
const { recordSale } = require('../services/ledger');
const { orderIdFromReference } = require('../utils/koraReference');

// ── KORA WEBHOOK ──
router.post('/webhook', express.json(), async (req, res) => {
    try {
        // Webhook signature verification (from official Kora docs)
        const hash = crypto
            .createHmac('sha256', process.env.KORA_SECRET_KEY)
            .update(JSON.stringify(req.body.data))
            .digest('hex');

        if (hash !== req.headers['x-korapay-signature']) {
            console.warn('[Kora Webhook] Invalid signature — rejected');
            return res.sendStatus(401);
        }

        // Always return 200 immediately — Kora requires this
        res.sendStatus(200);
        runtime.background(processKoraEvent(req.body).catch(err => console.error('[Kora Webhook] Processing error:', err.message)));
    } catch (error) {
        // Never let internal errors propagate to the HTTP response
        console.error('[Kora Webhook] Processing error:', error.message);
        // Still return 200 to prevent Kora from retrying
        if (!res.headersSent) {
            res.sendStatus(200);
        }
    }
});

// Customer messages about an order go out from the shop's own number when it has one.
async function processKoraEvent(body) {
    const ref = body?.data?.reference || body?.data?.payment_reference || '';
    const orderId = orderIdFromReference(ref);
    let sender = null;
    if (orderId) {
        const { data: o } = await supabase.from('orders').select('business_name').eq('id', orderId).maybeSingle();
        const { senderForBusiness } = require('../services/whatsappAccounts');
        if (o?.business_name) sender = await senderForBusiness(o.business_name).catch(() => null);
    }
    return withSender(sender, () => processKoraEventAs(body));
}

async function processKoraEventAs(body) {
    // Extract webhook data
    const { event, data } = body;
    const reference = data?.reference || data?.payment_reference || '';
    const orderId = orderIdFromReference(reference);

    // Log every incoming webhook
    console.log('[Kora Webhook] Event received:', event, '| ref:', reference);

    // ── ON EVENT "charge.success" ──
    if (event === 'charge.success') {
        // FIX 6 — Status message context guard
        // 1. Fetch the order to check status and get customer info
        const { data: order } = await supabase
            .from('orders')
            .select('customer_phone, business_name, items, total_amount, status')
            .eq('id', orderId)
            .single();

        if (!order) {
            console.warn('[Kora Webhook] Order not found:', orderId);
            return;
        }

        // 2. Check if we should send the message based on order status
        const terminalStatuses = ['cancelled', 'rejected', 'delivered'];
        if (terminalStatuses.includes(order.status)) {
            console.log(`[Kora Webhook] Skipping message for order ${orderId} with status: ${order.status}`);
            // Still update payment status but don't send message
            await supabase
                .from('orders')
                .update({ payment_status: 'paid', platform_fee: await platformFeeFor(orderId, order) })
                .eq('id', orderId);
            await recordSale(orderId);
            return;
        }

        // 3. Update payment status, and record Delivagh's fee so payouts know the shop's share
        await supabase
            .from('orders')
            .update({ payment_status: 'paid', platform_fee: await platformFeeFor(orderId, order) })
            .eq('id', orderId);
        await recordSale(orderId);

        // 4. Check customer's current session to see if they're mid-conversation
        const { data: session } = await supabase
            .from('customer_sessions')
            .select('business_name')
            .eq('customer_phone', order.customer_phone)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

        // 5. Prepare message with business name prefix if customer has different active session
        let message = `✅ Payment confirmed! GHS ${parseFloat(order.total_amount).toFixed(2)} received.\n\n` +
                     `Your order is being prepared. Thank you for ordering with us 🙏`;

        if (session && session.business_name !== order.business_name) {
            // Customer is in a different conversation - prepend business name for clarity
            message = `✅ Payment confirmed for your ${order.business_name} order! GHS ${parseFloat(order.total_amount).toFixed(2)} received. Being prepared now 🙏`;
        }

        // 6. Send WhatsApp confirmation
        await sendWhatsApp(order.customer_phone, message);

        // 7. Log success
        console.log('[Kora Webhook] Order', orderId, 'marked as paid ✅');
    }

    // ── ON EVENT "charge.failed" ──
    if (event === 'charge.failed') {
        await supabase
            .from('orders')
            .update({ payment_status: 'failed' })
            .eq('id', orderId);

        const { data: order } = await supabase
            .from('orders')
            .select('customer_phone, total_amount, delivery_type, business_name, business_id, customer_name, payment_link')
            .eq('id', orderId)
            .single();

        if (!order) {
            console.warn('[Kora Webhook] Order not found for failed charge:', orderId);
            return;
        }

        // Generate a new payment link for retry
        const { generateKoraPaymentLink } = require('../services/koraPayment');
        const { sendInteractiveButtons } = require('../services/whatsappHelpers');

        const linkResult = await generateKoraPaymentLink({
            id: orderId,
            total_amount: order.total_amount,
            business_name: order.business_name,
            business_id: order.business_id,
            customer_name: order.customer_name,
            // A link was already made for this order: Kora needs a new reference.
            retry: !!order.payment_link
        });

        const deliveryLabel = order.delivery_type === 'pickup' ? 'Pay on Pickup' : 'Pay on Delivery';

        if (linkResult.success) {
            await supabase
                .from('orders')
                .update({ payment_link: linkResult.link })
                .eq('id', orderId);

            const msg = `❌ Payment wasn't completed for your *${order.business_name}* order.\n\n` +
                `Your order is still confirmed. How would you like to pay?`;

            const buttons = [
                { id: 'pay_via_link', title: 'Pay via Link' },
                { id: `pay_on_delivery_${orderId}`, title: deliveryLabel }
            ];

            const sent = await sendInteractiveButtons(order.customer_phone, msg, buttons);
            if (!sent) {
                await sendWhatsApp(
                    order.customer_phone,
                    `❌ Payment wasn't completed. Pay here: ${linkResult.link}\nOr pay on ${order.delivery_type === 'pickup' ? 'pickup' : 'delivery'}.`
                );
            }
        } else {
            await sendWhatsApp(
                order.customer_phone,
                `❌ Payment wasn't completed for your *${order.business_name}* order.\n\n` +
                `Your order is still confirmed — please pay on ${order.delivery_type === 'pickup' ? 'pickup' : 'delivery'}.`
            );
        }

        console.log('[Kora Webhook] Order', orderId, 'payment failed — customer notified with options ❌');
    }

}

// Delivagh's cut of a paid order: the shop's transaction_fee_pct (default 3%).
// Never throws: a failed lookup leaves platform_fee empty rather than blocking the payment.
async function platformFeeFor(orderId, order) {
    try {
        const { data: biz } = await supabase.from('businesses')
            .select('transaction_fee_pct').eq('name', order.business_name).limit(1).maybeSingle();
        const pct = biz?.transaction_fee_pct == null ? 3 : parseFloat(biz.transaction_fee_pct) || 0;
        return Math.round(parseFloat(order.total_amount) * pct) / 100;
    } catch (e) {
        console.error('[Kora Webhook] fee lookup failed for order', orderId, e.message);
        return null;
    }
}

module.exports = router;
