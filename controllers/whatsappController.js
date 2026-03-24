const supabase = require('../services/supabase');
const twilio = require('twilio');

async function handleIncomingMessage(req, res) {
    const client = twilio(
        process.env.TWILIO_ACCOUNT_SID,
        process.env.TWILIO_AUTH_TOKEN
    );

    const incomingMsg = req.body.Body ? req.body.Body.trim() : '';
    const fromNumber = req.body.From;

    console.log('Message from ' + fromNumber + ': ' + incomingMsg);

    let replyMessage = '';
    const msgLower = incomingMsg.toLowerCase();

    if (!incomingMsg) {
        replyMessage = 'Welcome to DelivaGH! Please send your order.';

    } else if (msgLower === 'hi' || msgLower === 'hello') {
        replyMessage = 'Welcome to DelivaGH!\n\nPlease send your order using this format:\nOrder: 2x Jollof Rice, 1x Chicken';

    } else if (msgLower.startsWith('order:')) {
        const orderItems = incomingMsg.substring(6).trim();

        const { data, error } = await supabase
            .from('orders')
            .insert([{
                customer_phone: fromNumber,
                items: orderItems,
                status: 'pending',
                payment_status: 'unpaid',
                delivery_type: 'pending_selection'
            }])
            .select();

        if (error) {
            console.log('Order save error:', error.message);
            replyMessage = 'Sorry, there was an error. Please try again.';
        } else {
            const orderId = data[0].id.substring(0, 8).toUpperCase();
            replyMessage = 'Order received!\n\nOrder ID: #' + orderId + '\nItems: ' + orderItems + '\n\nHow would you like to receive your order?\nReply with:\n1. PICKUP - Come pick it up yourself\n2. DELIVERY - We bring it to you';
        }

    } else if (msgLower === 'pickup') {
        const { data, error } = await supabase
            .from('orders')
            .select('*')
            .eq('customer_phone', fromNumber)
            .eq('delivery_type', 'pending_selection')
            .order('created_at', { ascending: false })
            .limit(1);

        if (error || !data || data.length === 0) {
            replyMessage = 'No pending order found. Please send your order first.';
        } else {
            const order = data[0];
            await supabase
                .from('orders')
                .update({ delivery_type: 'pickup' })
                .eq('id', order.id);

            const orderId = order.id.substring(0, 8).toUpperCase();
            replyMessage = 'Perfect!\n\nOrder #' + orderId + ' confirmed for PICKUP!\nItems: ' + order.items + '\n\nWe will notify you when your order is ready!';
        }

    } else if (msgLower === 'delivery') {
        const { data, error } = await supabase
            .from('orders')
            .select('*')
            .eq('customer_phone', fromNumber)
            .eq('delivery_type', 'pending_selection')
            .order('created_at', { ascending: false })
            .limit(1);

        if (error || !data || data.length === 0) {
            replyMessage = 'No pending order found. Please send your order first.';
        } else {
            const order = data[0];
            await supabase
                .from('orders')
                .update({ delivery_type: 'delivery' })
                .eq('id', order.id);

            const orderId = order.id.substring(0, 8).toUpperCase();
            replyMessage = 'Great!\n\nOrder #' + orderId + ' confirmed for DELIVERY!\nItems: ' + order.items + '\n\nPlease reply with your delivery address:\nExample: Address: East Legon, Accra';
        }

    } else if (msgLower.startsWith('address:')) {
        const address = incomingMsg.substring(8).trim();

        const { data, error } = await supabase
            .from('orders')
            .select('*')
            .eq('customer_phone', fromNumber)
            .eq('delivery_type', 'delivery')
            .order('created_at', { ascending: false })
            .limit(1);

        if (error || !data || data.length === 0) {
            replyMessage = 'No delivery order found. Please start a new order.';
        } else {
            const order = data[0];
            await supabase
                .from('orders')
                .update({ delivery_address: address })
                .eq('id', order.id);

            const orderId = order.id.substring(0, 8).toUpperCase();
            replyMessage = 'Address saved!\n\nOrder #' + orderId + '\nItems: ' + order.items + '\nDelivery to: ' + address + '\n\nWe will confirm your order shortly!';
        }

    } else {
        replyMessage = 'Sorry, I did not understand that.\n\nTo place an order reply with:\nOrder: 2x Jollof Rice, 1x Water';
    }

    const twiml = new twilio.twiml.MessagingResponse();
    twiml.message(replyMessage);
    res.writeHead(200, { 'Content-Type': 'text/xml' });
    res.end(twiml.toString());
}

async function notifyCustomer(req, res) {
    const { customerPhone, orderId, status, deliveryType } = req.body;

    const client = twilio(
        process.env.TWILIO_ACCOUNT_SID,
        process.env.TWILIO_AUTH_TOKEN
    );

    let message = '';

    if (status === 'confirmed') {
        if (deliveryType === 'pickup') {
            message = 'DelivaGH: Your order #' + orderId + ' is READY for pickup! Please come collect your order.';
        } else {
            message = 'DelivaGH: Your order #' + orderId + ' has been CONFIRMED! Your rider will be on the way shortly.';
        }
    } else if (status === 'delivered') {
        if (deliveryType === 'pickup') {
            message = 'DelivaGH: Thank you for picking up order #' + orderId + '! We hope you enjoy it.';
        } else {
            message = 'DelivaGH: Your order #' + orderId + ' is on the way! Your rider is heading to you now.';
        }
    }

    try {
        await client.messages.create({
            from: process.env.TWILIO_WHATSAPP_NUMBER,
            to: customerPhone,
            body: message
        });
        res.json({ success: true });
    } catch (error) {
        console.log('Notification error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
}

module.exports = { handleIncomingMessage, notifyCustomer };