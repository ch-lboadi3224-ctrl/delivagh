const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const supabase = require('../services/supabase');
const { sendWhatsApp } = require('../services/whatsappSend');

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

        // Extract webhook data
        const { event, data } = req.body;
        const reference = data?.reference || data?.payment_reference || '';
        const orderId = reference.replace('DELIVAGH-', '');

        // Log every incoming webhook
        console.log('[Kora Webhook] Event received:', event, '| ref:', reference);

        // ── ON EVENT "charge.success" ──
        if (event === 'charge.success') {
            // 1. Update Supabase
            await supabase
                .from('orders')
                .update({ payment_status: 'paid' })
                .eq('id', orderId);

            // 2. Fetch the order to get customer_phone
            const { data: order } = await supabase
                .from('orders')
                .select('customer_phone, business_name, items, total_amount')
                .eq('id', orderId)
                .single();

            if (order) {
                // 3. Send WhatsApp confirmation
                await sendWhatsApp(
                    order.customer_phone,
                    `✅ Payment confirmed! GHS ${parseFloat(order.total_amount).toFixed(2)} received.\n\n` +
                    `Your order is being prepared. Thank you for ordering with us 🙏`
                );

                // 4. Log success
                console.log('[Kora Webhook] Order', orderId, 'marked as paid ✅');
            } else {
                console.warn('[Kora Webhook] Order not found:', orderId);
            }
        }

        // ── ON EVENT "charge.failed" ──
        if (event === 'charge.failed') {
            // 1. Update Supabase
            await supabase
                .from('orders')
                .update({ payment_status: 'failed' })
                .eq('id', orderId);

            // 2. Fetch the order to get customer_phone
            const { data: order } = await supabase
                .from('orders')
                .select('customer_phone')
                .eq('id', orderId)
                .single();

            if (order) {
                // 3. Send WhatsApp message
                await sendWhatsApp(
                    order.customer_phone,
                    `❌ Your MoMo payment could not be processed.\n\n` +
                    `Your order is still confirmed — please have cash ready for ` +
                    `delivery/pickup, or contact the vendor directly.`
                );

                // 4. Log failure
                console.log('[Kora Webhook] Order', orderId, 'payment failed ❌');
            } else {
                console.warn('[Kora Webhook] Order not found:', orderId);
            }
        }

    } catch (error) {
        // Never let internal errors propagate to the HTTP response
        console.error('[Kora Webhook] Processing error:', error.message);
        // Still return 200 to prevent Kora from retrying
        if (!res.headersSent) {
            res.sendStatus(200);
        }
    }
});

module.exports = router;
