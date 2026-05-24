const supabase = require('../services/supabase');
const { initiateKoraMoMoCharge, generateKoraPaymentLink } = require('../services/koraPayment');
const { detectNetwork } = require('./detectNetwork');
const { sendWhatsApp } = require('../services/whatsappSend');
const { sendInteractiveButtons } = require('../services/whatsappHelpers');

/**
 * Trigger Kora MoMo charge if order is MoMo payment
 * Called from both auto-accept flow and manual vendor confirm flow
 * @param {string} orderId - Order UUID
 */
async function triggerKoraIfMomo(orderId) {
    // GUARD 1 — Fetch order
    const { data: order, error: orderError } = await supabase
        .from('orders')
        .select('*')
        .eq('id', orderId)
        .single();
    
    if (orderError || !order) {
        console.log('[kora-helper] Order not found:', orderId);
        return;
    }
    
    // GUARD 2 — Only MoMo orders
    if (order.payment_method !== 'momo') {
        console.log(`[kora-helper] Order ${orderId} is not MoMo — skipping`);
        return;
    }
    
    // GUARD 3 — Must have valid momo_number
    if (!order.momo_number || order.momo_number === 'same' || order.momo_number.trim() === '') {
        console.log(`[kora-helper] Order ${orderId} has no valid momo_number — skipping`);
        return;
    }
    
    // GUARD 4 — Don't charge if already paid
    if (order.payment_status === 'paid') {
        console.log(`[kora-helper] Order ${orderId} already paid — skipping`);
        return;
    }
    
    // GUARD 5 — Don't charge if already processing
    if (order.payment_status === 'processing') {
        console.log(`[kora-helper] Order ${orderId} already processing — skipping`);
        return;
    }
    
    // DETECT NETWORK
    const network = order.momo_network || detectNetwork(order.momo_number);
    const networkLower = (network || '').toLowerCase();
    
    // If order.momo_network was missing, update it in Supabase
    if (!order.momo_network && networkLower) {
        await supabase
            .from('orders')
            .update({ momo_network: networkLower })
            .eq('id', orderId);
        console.log(`[kora-helper] Updated order ${orderId} with network: ${networkLower}`);
    }
    
    // GUARD 6 — AirtelTigo: offer payment link + pay on delivery
    if (networkLower === 'airteltigo') {
        console.log(`[kora-helper] AirtelTigo — offering payment link for order ${orderId}`);

        // Fetch business contact + vendor momo number
        const { data: biz } = await supabase
            .from('businesses')
            .select('contact_number, momo_number, name')
            .eq('name', order.business_name)
            .maybeSingle();

        // Generate Kora payment link
        const linkResult = await generateKoraPaymentLink({
            id: orderId,
            total_amount: order.total_amount,
            business_name: order.business_name,
            customer_name: order.customer_name
        });

        const deliveryLabel = order.delivery_type === 'pickup' ? 'Pay on Pickup' : 'Pay on Delivery';

        if (linkResult.success) {
            // Save payment link to order
            await supabase
                .from('orders')
                .update({ payment_link: linkResult.link })
                .eq('id', orderId);

            const msg = `💳 Ready to pay *GHS ${parseFloat(order.total_amount).toFixed(2)}*?\n\n` +
                `AirtelTigo doesn't support auto-prompts. Choose how to pay:`;

            const buttons = [
                { id: 'pay_via_link', title: 'Pay via Link' },
                { id: `pay_on_delivery_${orderId}`, title: deliveryLabel }
            ];

            const sent = await sendInteractiveButtons(order.customer_phone, msg, buttons);

            if (!sent) {
                // Fallback: send link as plain text
                await sendWhatsApp(
                    order.customer_phone,
                    `💳 Pay GHS ${parseFloat(order.total_amount).toFixed(2)} here:\n${linkResult.link}\n\nOr reply *cash* to pay on ${order.delivery_type === 'pickup' ? 'pickup' : 'delivery'}.`
                );
            }
        } else {
            // Link generation failed — fall back to cash message
            const contactLine = biz?.contact_number
                ? `\n\n📞 Contact vendor: ${biz.contact_number}`
                : '';
            await sendWhatsApp(
                order.customer_phone,
                `💳 Please pay *GHS ${parseFloat(order.total_amount).toFixed(2)}* on ${order.delivery_type === 'pickup' ? 'pickup' : 'delivery'}.${contactLine}`
            );
        }
        return;
    }
    
    // GUARD 7 — Only MTN and Telecel go through Kora
    if (networkLower !== 'mtn' && networkLower !== 'telecel') {
        console.log(`[kora-helper] Unknown network ${network} — skipping order ${orderId}`);
        return;
    }
    
    // MARK AS PROCESSING (prevents double charge)
    await supabase
        .from('orders')
        .update({ payment_status: 'processing' })
        .eq('id', orderId);
    
    console.log(`[kora-helper] Marked order ${orderId} as processing`);
    
    // INITIATE KORA CHARGE
    try {
        const orderWithNetwork = { ...order, momo_network: networkLower };
        const koraResult = await initiateKoraMoMoCharge(orderWithNetwork);
        
        const authModel = koraResult.auth_model;
        const transactionRef = koraResult.transaction_reference || koraResult.reference;
        
        if (transactionRef) {
            await supabase
                .from('orders')
                .update({ kora_transaction_ref: transactionRef })
                .eq('id', orderId);
        }
        
        console.log(`[kora-helper] Charge initiated | order: ${orderId} | network: ${networkLower} | ref: ${transactionRef} | auth_model: ${authModel}`);
        
        if (authModel === 'OTP') {
            await supabase
                .from('customer_sessions')
                .update({
                    phase: 'awaiting_momo_otp',
                    pending_order_id: orderId
                })
                .eq('customer_phone', order.customer_phone);
            
            await sendWhatsApp(
                order.customer_phone,
                `🔐 An OTP has been sent to your MoMo number.\n\nPlease enter the OTP here to authorize your payment:`
            );
            console.log(`[kora-helper] OTP flow — session set to awaiting_momo_otp for order ${orderId}`);
            return;
        }
        
        const momoDisplay = order.momo_number.slice(-4);
        await sendWhatsApp(
            order.customer_phone,
            `💳 A payment prompt has been sent to your MoMo number ending in ${momoDisplay}.\n\nPlease check your phone and enter your PIN to complete payment 🙏`
        );
        
        console.log(`[kora-helper] STK prompt message sent to customer for order ${orderId}`);
        
    } catch (chargeErr) {
        console.error(`[kora-helper] Charge failed for order ${orderId}:`, chargeErr.message);
        
        // Revert payment_status back to "unpaid"
        await supabase
            .from('orders')
            .update({ payment_status: 'unpaid' })
            .eq('id', orderId);
        
        console.log(`[kora-helper] Reverted order ${orderId} to unpaid status`);
        
        // Send user-friendly WhatsApp message to customer
        try {
            const { data: ord } = await supabase
                .from('orders')
                .select('customer_phone, business_name, business_id')
                .eq('id', orderId)
                .single();
            
            if (ord?.customer_phone) {
                let vendorPhone = null;
                
                const businessQuery = supabase
                    .from('businesses')
                    .select('phone, contact_number');
                
                if (ord.business_id) {
                    businessQuery.eq('id', ord.business_id);
                } else {
                    businessQuery.eq('name', ord.business_name);
                }
                
                const { data: biz } = await businessQuery.maybeSingle();
                vendorPhone = biz?.contact_number || biz?.phone || null;
                
                const phoneLine = vendorPhone ? ` on ${vendorPhone}` : '';
                
                if (chargeErr.message && chargeErr.message.includes('below minimum charge amount')) {
                    await sendWhatsApp(
                        ord.customer_phone,
                        `Sorry, your order total is below the minimum of GHS 10 required for MoMo payment. Please add more items or contact the vendor directly${phoneLine}.`
                    );
                } else {
                    await sendWhatsApp(
                        ord.customer_phone,
                        `Sorry, we couldn't process your MoMo payment. Please try again or contact the vendor directly${phoneLine}.`
                    );
                }
            }
        } catch (msgErr) {
            console.error(`[kora-helper] Failed to send error message for order ${orderId}:`, msgErr.message);
        }
        
        // Do NOT re-throw — caller must not crash
    }
}

module.exports = { triggerKoraIfMomo };
