const express = require('express');
const router = express.Router();
const supabase = require('../services/supabase');
const { verifyPayment } = require('../services/paystack');
const twilio = require('twilio');

// Paystack redirects here after payment
router.get('/verify', async (req, res) => {
    const { reference } = req.query;

    if (!reference) {
        return res.send('Invalid payment reference');
    }

    try {
        const payment = await verifyPayment(reference);

        if (payment && payment.status === 'success') {
            const orderId = payment.metadata?.order_id;
            const customerPhone = payment.metadata?.customer_phone;
            const amountPaid = payment.amount / 100; // Convert from pesewas

            if (orderId) {
                // Update order payment status
                await supabase
                    .from('orders')
                    .update({ payment_status: 'paid' })
                    .eq('id', orderId);

                // Notify customer via WhatsApp
                // Send via whatsapp-web.js
                try {
                    await axios.post('http://localhost:3001/send', {
                        to: customerPhone,
                        message: 'DelivaGH: Payment of GHS ' + amountPaid.toFixed(2) + ' received! Your order #' + orderId.substring(0, 8).toUpperCase() + ' is confirmed. We will start preparing it now!'
                    });
                } catch (e) {
                    console.log('WhatsApp web notify error:', e.message);
                }

                // Send via Twilio as well
                try {
                    const twilioClient = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
                    await twilioClient.messages.create({
                        from: process.env.TWILIO_WHATSAPP_NUMBER,
                        to: 'whatsapp:' + customerPhone,
                        body: 'DelivaGH: Payment of GHS ' + amountPaid.toFixed(2) + ' received! Your order #' + orderId.substring(0, 8).toUpperCase() + ' is confirmed. We will start preparing it now!'
                    });
                } catch (e) {
                    console.log('Twilio notify error:', e.message);
                }

                // Return success page
                res.send(`
                    <!DOCTYPE html>
                    <html>
                    <head>
                        <title>Payment Successful</title>
                        <meta name="viewport" content="width=device-width, initial-scale=1">
                        <style>
                            body { font-family: Arial, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f8fafc; }
                            .card { background: white; padding: 40px; border-radius: 20px; text-align: center; box-shadow: 0 4px 20px rgba(0,0,0,0.1); max-width: 400px; width: 90%; }
                            .icon { font-size: 60px; margin-bottom: 16px; }
                            h1 { color: #16a34a; margin: 0 0 8px; }
                            p { color: #64748b; margin: 0 0 24px; }
                            .amount { font-size: 32px; font-weight: 800; color: #0f172a; margin: 16px 0; }
                            .order { background: #f1f5f9; padding: 12px 20px; border-radius: 10px; font-weight: 700; color: #374151; }
                        </style>
                    </head>
                    <body>
                        <div class="card">
                            <h1>Payment Successful!</h1>
                            <p>Your payment has been received</p>
                            <div class="amount">GHS ${amountPaid.toFixed(2)}</div>
                            <div class="order">Order #${orderId.substring(0, 8).toUpperCase()}</div>
                            <p style="margin-top: 20px; font-size: 13px;">You will receive a WhatsApp confirmation shortly. You can close this page.</p>
                        </div>
                    </body>
                    </html>
                `);
            }
        } else {
            res.send(`
                <!DOCTYPE html>
                <html>
                <head>
                    <title>Payment Failed</title>
                    <style>
                        body { font-family: Arial, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f8fafc; }
                        .card { background: white; padding: 40px; border-radius: 20px; text-align: center; box-shadow: 0 4px 20px rgba(0,0,0,0.1); }
                        h1 { color: #dc2626; }
                        p { color: #64748b; }
                    </style>
                </head>
                <body>
                    <div class="card">
                        <h1>Payment Failed</h1>
                        <p>Something went wrong. Please try again.</p>
                    </div>
                </body>
                </html>
            `);
        }
    } catch (error) {
        console.log('Payment verify error:', error.message);
        res.send('Error verifying payment');
    }
});

// Paystack webhook for real-time notifications
router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    const crypto = require('crypto');
    const hash = crypto
        .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY)
        .update(JSON.stringify(req.body))
        .digest('hex');

    if (hash !== req.headers['x-paystack-signature']) {
        return res.status(401).send('Invalid signature');
    }

    const event = req.body;

    if (event.event === 'charge.success') {
        const orderId = event.data.metadata?.order_id;
        const customerPhone = event.data.metadata?.customer_phone;
        const amountPaid = event.data.amount / 100;

        if (orderId) {
            await supabase
                .from('orders')
                .update({ payment_status: 'paid' })
                .eq('id', orderId);

            console.log('Payment confirmed for order:', orderId);
        }
    }

    res.sendStatus(200);
});

module.exports = router;