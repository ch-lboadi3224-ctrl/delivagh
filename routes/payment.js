const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const supabase = require('../services/supabase');
const { verifyPayment } = require('../services/paystack');
const { sendWhatsApp } = require('../services/whatsappSend');
const { recordSale } = require('../services/ledger');

// ── PAYSTACK WEBHOOK ──
router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    const paystackSecret = process.env.PAYSTACK_SECRET_KEY;
    if (!paystackSecret) {
        console.log('PAYSTACK_SECRET_KEY not set — rejecting webhook');
        return res.status(500).send('Server misconfigured');
    }

    // 1. Verify signature
    const hash = crypto
        .createHmac('sha512', paystackSecret)
        .update(req.body)
        .digest('hex');

    if (hash !== req.headers['x-paystack-signature']) {
        console.log('Invalid Paystack webhook signature — rejected');
        return res.status(401).send('Unauthorized');
    }

    // 2. Acknowledge immediately
    res.sendStatus(200);

    try {
        const event = JSON.parse(req.body.toString());
        console.log('Paystack webhook event:', event.event);

        if (event.event === 'charge.success') {
            const { metadata, amount, reference } = event.data;
            const orderId = metadata?.order_id;
            const customerPhone = metadata?.customer_phone;
            const businessName = metadata?.business_name;

            if (!orderId || !customerPhone) {
                console.log('Missing orderId or customerPhone in webhook metadata');
                return;
            }

            // 3. Double-verify with Paystack API
            const verified = await verifyPayment(reference);
            if (!verified || verified.status !== 'success') {
                console.log('Paystack double-verify failed for reference:', reference);
                return;
            }

            // 4. Check order exists and isn't already paid
            const { data: order } = await supabase
                .from('orders')
                .select('total_amount, payment_status, business_name, payment_link')
                .eq('id', orderId)
                .single();

            if (!order) {
                console.log('Order not found for id:', orderId);
                return;
            }

            if (order.payment_status === 'paid') {
                console.log('Order already paid — skipping duplicate webhook:', orderId);
                return;
            }

            // 5. Verify amount matches (allow 1 GHS tolerance for rounding)
            const paidAmountGHS = amount / 100;
            const expectedAmountGHS = parseFloat(order.total_amount);
            if (Math.abs(paidAmountGHS - expectedAmountGHS) > 1) {
                console.log('Amount mismatch — paid:', paidAmountGHS, 'expected:', expectedAmountGHS, 'orderId:', orderId);
                return;
            }

            // 6. Mark as paid
            const { error } = await supabase
                .from('orders')
                .update({ 
                    payment_status: 'paid',
                    payment_method: order.payment_link ? 'momo_link' : 'momo',
                    paid_at: new Date().toISOString(),
                    paystack_reference: reference 
                })
                .eq('id', orderId);

            if (error) {
                console.log('Supabase update error:', error.message);
                return;
            }

            await recordSale(orderId);
            console.log('Order marked as paid:', orderId, 'amount GHS:', paidAmountGHS, 'method:', order.payment_link ? 'momo_link' : 'momo');

            // 7. Notify customer
            const shortId = orderId.substring(0, 8).toUpperCase();
            await sendWhatsApp(
                customerPhone,
                `Payment received ✅\n\nYour vendor has been notified and will prepare your order shortly. Order #${shortId}`,
                { business: order.business_name }
            );
            
            // 8. Notify vendor
            try {
                const { data: bizData } = await supabase
                    .from('businesses')
                    .select('contact_number')
                    .or(`name.eq.${order.business_name},business_name.eq.${order.business_name}`)
                    .maybeSingle();
                
                if (bizData?.contact_number) {
                    const vendorPhone = String(bizData.contact_number).trim();
                    if (vendorPhone) {
                        await sendWhatsApp(
                            vendorPhone.startsWith('whatsapp:') ? vendorPhone : 'whatsapp:+' + vendorPhone.replace(/\D/g, ''),
                            `💰 Payment of GHS ${paidAmountGHS.toFixed(2)} received for order #${shortId}.`,
                            { shared: true }
                        );
                        console.log('[webhook] Vendor notified:', vendorPhone);
                    }
                }
            } catch (vendorError) {
                console.log('[webhook] Vendor notification error:', vendorError.message);
            }
        } else if (event.event === 'charge.failed') {
            // Handle failed charge
            const { metadata } = event.data;
            const customerPhone = metadata?.customer_phone;
            
            if (customerPhone) {
                await sendWhatsApp(
                    customerPhone,
                    'Payment was not completed. Please try again by sending your MoMo number, or contact your vendor directly.'
                );
                console.log('[webhook] Customer notified of failed payment');
            }
        }
    } catch (e) {
        console.log('Webhook processing error:', e.message);
    }
});

// ── PAYMENT VERIFY PAGE ──
router.get('/verify', async (req, res) => {
    const reference = req.query.reference || req.query.trxref;

    if (!reference) {
        return res.send(`
            <html><body style="font-family:sans-serif;text-align:center;padding:60px;">
                <h2>❌ Invalid payment link</h2>
                <p>Please contact the vendor.</p>
            </body></html>
        `);
    }

    try {
        const payment = await verifyPayment(reference);

        if (payment && payment.status === 'success') {
            const orderId = payment.metadata?.order_id;
            const amountGHS = (payment.amount / 100).toFixed(2);

            // Backup mark as paid in case webhook hasn't fired yet
            if (orderId) {
                const { data: order } = await supabase
                    .from('orders')
                    .select('payment_status')
                    .eq('id', orderId)
                    .single();

                if (order && order.payment_status !== 'paid') {
                    await supabase
                        .from('orders')
                        .update({ payment_status: 'paid' })
                        .eq('id', orderId);
                }
            }

            return res.send(`
                <!DOCTYPE html>
                <html>
                <head>
                    <title>Payment Successful</title>
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <style>
                        * { box-sizing: border-box; margin: 0; padding: 0; }
                        body { font-family: Arial, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; background: #f0fdf4; padding: 20px; }
                        .card { background: white; padding: 48px 40px; border-radius: 24px; text-align: center; box-shadow: 0 8px 32px rgba(0,0,0,0.08); max-width: 400px; width: 100%; }
                        .icon { font-size: 64px; margin-bottom: 20px; }
                        h1 { color: #16a34a; font-size: 24px; margin-bottom: 8px; }
                        .amount { font-size: 40px; font-weight: 800; color: #0f172a; margin: 20px 0; }
                        .order-id { background: #f1f5f9; padding: 12px 20px; border-radius: 10px; font-weight: 700; color: #374151; display: inline-block; }
                        .note { margin-top: 24px; font-size: 13px; color: #94a3b8; line-height: 1.6; }
                    </style>
                </head>
                <body>
                    <div class="card">
                        <div class="icon">✅</div>
                        <h1>Payment Successful!</h1>
                        <div class="amount">GHS ${amountGHS}</div>
                        <div class="order-id">Order #${orderId?.substring(0, 8).toUpperCase()}</div>
                        <p class="note">Your payment has been received. You'll get a WhatsApp message shortly. You can close this page.</p>
                    </div>
                </body>
                </html>
            `);
        } else {
            return res.send(`
                <!DOCTYPE html>
                <html>
                <head>
                    <title>Payment Failed</title>
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <style>
                        * { box-sizing: border-box; margin: 0; padding: 0; }
                        body { font-family: Arial, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; background: #fef2f2; padding: 20px; }
                        .card { background: white; padding: 48px 40px; border-radius: 24px; text-align: center; box-shadow: 0 8px 32px rgba(0,0,0,0.08); max-width: 400px; width: 100%; }
                        h1 { color: #dc2626; margin-bottom: 12px; }
                        p { color: #64748b; line-height: 1.6; }
                    </style>
                </head>
                <body>
                    <div class="card">
                        <div style="font-size:64px;margin-bottom:20px;">❌</div>
                        <h1>Payment Failed</h1>
                        <p>Something went wrong with your payment.<br/>Please go back to WhatsApp and try again.</p>
                    </div>
                </body>
                </html>
            `);
        }
    } catch (error) {
        console.log('Payment verify error:', error.message);
        return res.send(`<html><body style="text-align:center;padding:60px;"><h2>Something went wrong. Please try again.</h2></body></html>`);
    }
});

module.exports = router;