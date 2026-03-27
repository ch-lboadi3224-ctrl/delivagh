const supabase = require('../services/supabase');
const twilio = require('twilio');
const Groq = require('groq-sdk');
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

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

    // Get all registered businesses
    const { data: businesses } = await supabase
        .from('registered_businesses')
        .select('*')
        .order('business_name', { ascending: true });

    // Check if customer has an active session (selected a business)
    const { data: sessionData } = await supabase
        .from('customer_sessions')
        .select('*')
        .eq('customer_phone', fromNumber)
        .order('created_at', { ascending: false })
        .limit(1);

    const activeSession = sessionData && sessionData.length > 0 ? sessionData[0] : null;
    const selectedBusiness = activeSession ? activeSession.business_name : null;

    if (!incomingMsg) {
        replyMessage = 'Welcome to DelivaGH! Send "Hi" to get started.';

    } else if (msgLower === 'hi' || msgLower === 'hello' || msgLower === 'start') {
        // Show list of businesses
        let bizList = 'Welcome to DelivaGH!\n\nPlease select a business:\n\n';
        businesses.forEach((biz, index) => {
            bizList += (index + 1) + '. ' + biz.business_name + '\n';
            if (biz.description) {
                bizList += '   ' + biz.description + '\n';
            }
            bizList += '\n';
        });
        bizList += 'Reply with the number of the business e.g. "1"';
        replyMessage = bizList;

    }
} else if (!selectedBusiness) {
    // Use AI to understand which business the customer wants
    const bizNames = businesses.map((b, i) => (i + 1) + '. ' + b.business_name).join('\n');

    const response = await groq.chat.completions.create({
        model: 'llama3-8b-8192',
        max_tokens: 50,
        messages: [
            {
                role: 'system',
                content: `You help identify which business a customer wants from this list:\n${bizNames}\n\nRespond with ONLY the exact business name from the list, nothing else. If you cannot determine which business they want, respond with "UNKNOWN".`
            },
            {
                role: 'user',
                content: incomingMsg
            }
        ]
    });

    const chosenBiz = response.choices[0].message.content.trim();
    const matchedBiz = businesses.find(b =>
        b.business_name.toLowerCase() === chosenBiz.toLowerCase()
    );

    if (!matchedBiz || chosenBiz === 'UNKNOWN') {
        let bizList = 'Please select a business:\n\n';
        businesses.forEach((biz, index) => {
            bizList += (index + 1) + '. ' + biz.business_name + '\n';
            if (biz.description) bizList += '   ' + biz.description + '\n';
            bizList += '\n';
        });
        bizList += 'Reply with the number or name of the business';
        replyMessage = bizList;
    } else {
        await supabase.from('customer_sessions').insert([{
            customer_phone: fromNumber,
            business_name: matchedBiz.business_name
        }]);

        await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);

        replyMessage = 'You selected ' + matchedBiz.business_name + '!\n\nHow can I help you? You can:\n- Ask to see our MENU\n- Place an order e.g. "I want 2 jollof rice"\n- Type BACK to choose a different business';
    }

        // Save session
        await supabase.from('customer_sessions').insert([{
            customer_phone: fromNumber,
            business_name: chosen.business_name
        }]);

        replyMessage = 'You selected ' + chosen.business_name + '!\n\nReply with:\n1. MENU - See the menu\n2. Order: [items] - Place an order\n3. BACK - Choose a different business';

    } else if (msgLower === 'back') {
        // Clear session
        await supabase
            .from('customer_sessions')
            .delete()
            .eq('customer_phone', fromNumber);

        let bizList = 'Please select a business:\n\n';
        businesses.forEach((biz, index) => {
            bizList += (index + 1) + '. ' + biz.business_name + '\n\n';
        });
        bizList += 'Reply with the number e.g. "1"';
        replyMessage = bizList;

    } else if (msgLower === 'menu' || msgLower === 'prices') {
        if (!selectedBusiness) {
            replyMessage = 'Please select a business first. Send "Hi" to start.';
        } else {
            const { data: menuItems } = await supabase
                .from('menus')
                .select('*')
                .eq('business_name', selectedBusiness)
                .eq('available', true)
                .order('item_name', { ascending: true });

            if (!menuItems || menuItems.length === 0) {
                replyMessage = selectedBusiness + ' has no menu items yet.';
            } else {
                let menuText = selectedBusiness + ' Menu:\n\n';
                menuItems.forEach((item, index) => {
                    menuText += (index + 1) + '. ' + item.item_name + ' - GHS ' + item.item_price + '\n';
                    if (item.item_description) {
                        menuText += '   ' + item.item_description + '\n';
                    }
                    menuText += '\n';
                });
                menuText += 'To order reply with:\nOrder: 2x Jollof Rice, 1x Waakye';
                replyMessage = menuText;
            }
        }

    } else if (msgLower.startsWith('order:')) {
        if (!selectedBusiness) {
            replyMessage = 'Please select a business first. Send "Hi" to start.';
        } else {
            const orderItems = incomingMsg.substring(6).trim();

            const { data, error } = await supabase
                .from('orders')
                .insert([{
                    customer_phone: fromNumber,
                    items: orderItems,
                    status: 'pending',
                    payment_status: 'unpaid',
                    delivery_type: 'pending_selection',
                    business_name: selectedBusiness
                }])
                .select();

            if (error) {
                console.log('Order save error:', error.message);
                replyMessage = 'Sorry, there was an error. Please try again.';
            } else {
                const orderId = data[0].id.substring(0, 8).toUpperCase();
                replyMessage = 'Order received!\n\nOrder ID: #' + orderId + '\nBusiness: ' + selectedBusiness + '\nItems: ' + orderItems + '\n\nHow would you like to receive your order?\nReply with:\n1. PICKUP - Come pick it up yourself\n2. DELIVERY - We bring it to you';
            }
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
        replyMessage = 'Sorry, I did not understand that.\n\nSend "Hi" to start over.';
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