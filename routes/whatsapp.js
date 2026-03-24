const supabase = require('../services/supabase');
const twilio = require('twilio');

async function handleIncomingMessage(req, res) {
    const client = twilio(
        process.env.TWILIO_ACCOUNT_SID,
        process.env.TWILIO_AUTH_TOKEN
    );

    const incomingMsg = req.body.Body?.trim();
    const fromNumber = req.body.From;

    console.log(`Message from ${fromNumber}: ${incomingMsg}`);

    let replyMessage = '';

    if (!incomingMsg) {
        replyMessage = `Welcome to DelivaGH! 
    
Reply with your order. Example:
"Order: 2x Jollof Rice, 1x Water"`;

    } else if (
        incomingMsg.toLowerCase() === 'hi' 
        incomingMsg.toLowerCase() === 'hello'
    ) {
        replyMessage = `Welcome to DelivaGH! 

Please send your order using this format:
"Order: 2x Jollof Rice, 1x Chicken"`;

    } else if (incomingMsg.toLowerCase().startsWith('order:')) {
        const orderItems = incomingMsg.substring(6).trim();

        // Save order with pending delivery type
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
            replyMessage = `Order received! 

Order ID: #${orderId}
Items: ${orderItems}

How would you like to receive your order?
Reply with:
1. *PICKUP* - Come pick it up yourself
2. *DELIVERY* - We bring it to you`;
        }

    } else if (incomingMsg.toLowerCase() === 'pickup') {
        // Find latest pending order for this customer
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
            replyMessage = `Perfect! 

Order #${orderId} confirmed for PICKUP!
Items: ${order.items}

We will notify you when your order is ready for pickup. See you soon!`;
        }

    } else if (incomingMsg.toLowerCase() === 'delivery') {
        // Find latest pending order for this customer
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
            replyMessage = `Great! 

Order #${orderId} confirmed for DELIVERY!
Items: ${order.items}

Please reply with your delivery address:
Example: "Address: East Legon, Accra"`;
        }

    } else if (incomingMsg.toLowerCase().startsWith('address:')) {
        const address = incomingMsg.substring(8).trim();

        // Find latest delivery order for this customer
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
            replyMessage = `Address saved! 

Order #${orderId}
Items: ${order.items}
Delivery to: ${address}

We will confirm your order shortly!`;
        }

    } else {
        replyMessage = `Sorry, I did not understand that. 

To place an order reply with:
"Order: 2x Jollof Rice, 1x Water"`;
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
            message = `DelivaGH: Your order #${orderId} is READY for pickup! Please come collect your order. Thank you!`;
        } else {
            message = `DelivaGH: Your order #${orderId} has been CONFIRMED! Your rider will be on the way shortly.`;
        }
    } else if (status === 'delivered') {
        if (deliveryType === 'pickup') {
            message = `DelivaGH: Thank you for picking up order #${orderId}! We hope you enjoy it.`;
        } else {
            message = `DelivaGH: Your order #${orderId} is on the way! Your rider is heading to you now.`;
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