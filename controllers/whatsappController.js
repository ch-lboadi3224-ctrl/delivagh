const axios = require('axios');
const supabase = require('../services/supabase');
const twilio = require('twilio');
const { processMessage } = require('../services/ai');
const Groq = require('groq-sdk');
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });


async function handleIncomingMessage(req, res) {
    const incomingMsg = req.body.Body ? req.body.Body.trim() : '';
    const fromNumber = req.body.From;

    console.log('Message from ' + fromNumber + ': ' + incomingMsg);

    res.writeHead(200, { 'Content-Type': 'text/xml' });
    res.end('<Response></Response>');

    processInBackground(incomingMsg, fromNumber);
}

async function getBotReply(incomingMsg, fromNumber) {
    const msgLower = incomingMsg.toLowerCase();

    const { data: businesses } = await supabase
        .from('registered_businesses')
        .select('*')
        .order('business_name', { ascending: true });

    const { data: sessionData } = await supabase
        .from('customer_sessions')
        .select('*')
        .eq('customer_phone', fromNumber)
        .order('created_at', { ascending: false })
        .limit(1);

    const activeSession = sessionData && sessionData.length > 0 ? sessionData[0] : null;
    const selectedBusiness = activeSession ? activeSession.business_name : null;

    const { data: history } = await supabase
        .from('conversation_history')
        .select('*')
        .eq('customer_phone', fromNumber)
        .eq('business_name', selectedBusiness || '')
        .order('created_at', { ascending: true })
        .limit(6);

    const conversationHistory = history || [];

    const { data: cartData } = await supabase
        .from('carts')
        .select('*')
        .eq('customer_phone', fromNumber)
        .eq('business_name', selectedBusiness || '')
        .order('updated_at', { ascending: false })
        .limit(1);

    const currentCart = cartData && cartData.length > 0 ? cartData[0].items : [];

    if (!incomingMsg) return 'Welcome to DelivaGH! Send "Hi" to get started.';

    if (msgLower === 'hi' || msgLower === 'hello' || msgLower === 'start') {
        await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
        await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
        await supabase.from('carts').delete().eq('customer_phone', fromNumber);

        let bizList = 'Welcome to DelivaGH!\n\nPlease select a business:\n\n';
        businesses.forEach((biz, index) => {
            bizList += (index + 1) + '. ' + biz.business_name + '\n';
            if (biz.description) bizList += '   ' + biz.description + '\n';
            bizList += '\n';
        });
        bizList += 'Reply with the number or name of the business';
        return bizList;
    }

    if (msgLower === 'back') {
        await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
        await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
        await supabase.from('carts').delete().eq('customer_phone', fromNumber);

        let bizList = 'Please select a business:\n\n';
        businesses.forEach((biz, index) => {
            bizList += (index + 1) + '. ' + biz.business_name + '\n';
            if (biz.description) bizList += '   ' + biz.description + '\n';
            bizList += '\n';
        });
        return bizList + 'Reply with the number or name of the business';
    }

    if (!selectedBusiness) {
        const bizNames = businesses.map((b, i) => (i + 1) + '. ' + b.business_name).join('\n');
        const response = await groq.chat.completions.create({
            model: 'llama-3.3-70b-versatile',
            max_tokens: 50,
            messages: [
                { role: 'system', content: 'You help identify which business a customer wants from this list:\n' + bizNames + '\n\nRespond with ONLY the exact business name. If unclear respond with "UNKNOWN".' },
                { role: 'user', content: incomingMsg }
            ]
        });

        const chosenBiz = response.choices[0].message.content.trim();
        const matchedBiz = businesses.find(b => b.business_name.toLowerCase() === chosenBiz.toLowerCase());

        if (!matchedBiz || chosenBiz === 'UNKNOWN') {
            let bizList = 'Please select a business:\n\n';
            businesses.forEach((biz, index) => {
                bizList += (index + 1) + '. ' + biz.business_name + '\n';
                if (biz.description) bizList += '   ' + biz.description + '\n';
                bizList += '\n';
            });
            return bizList + 'Reply with the number or name of the business';
        }

        await supabase.from('customer_sessions').insert([{ customer_phone: fromNumber, business_name: matchedBiz.business_name }]);
        await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
        await supabase.from('carts').delete().eq('customer_phone', fromNumber);
        return 'You selected ' + matchedBiz.business_name + '!\n\nHow can I help you?\n- Ask to see our MENU\n- Place an order\n- Type BACK to choose a different business';
    }

    // AI handles the rest
    const { data: menuItems } = await supabase
        .from('menus')
        .select('*')
        .eq('business_name', selectedBusiness)
        .eq('available', true);

    const aiResponse = await processMessage(incomingMsg, selectedBusiness, menuItems || [], conversationHistory, currentCart);

    console.log('AI Response:', aiResponse);

    await supabase.from('conversation_history').insert([
        { customer_phone: fromNumber, business_name: selectedBusiness, role: 'user', content: incomingMsg }
    ]);

    // Handle CART_UPDATE
    if (aiResponse.includes('CART_UPDATE:')) {
        const cartMatch = aiResponse.match(/CART_UPDATE:(\{[\s\S]*?\})\s*$/m);
        if (cartMatch) {
            try {
                const cartAction = JSON.parse(cartMatch[1]);
                const total = cartAction.items.reduce((sum, i) => sum + (i.price * i.qty), 0);
                const { data: existingCart } = await supabase.from('carts').select('*').eq('customer_phone', fromNumber).eq('business_name', selectedBusiness).limit(1);
                if (existingCart && existingCart.length > 0) {
                    await supabase.from('carts').update({ items: cartAction.items, total, updated_at: new Date().toISOString() }).eq('id', existingCart[0].id);
                } else {
                    await supabase.from('carts').insert([{ customer_phone: fromNumber, business_name: selectedBusiness, items: cartAction.items, total }]);
                }
            } catch (e) { console.log('Cart parse error:', e.message); }
        }
    }

    // Strip action tags from response - use greedy match to get full JSON blocks
    let cleanResponse = aiResponse
        .replace(/CART_UPDATE:\{[\s\S]*\}/g, '')
        .replace(/ORDER:\{[\s\S]*\}/g, '')
        .trim();

    // Handle ORDER + Paystack
    if (aiResponse.includes('ORDER:')) {
        const orderMatch = aiResponse.match(/ORDER:(\{[\s\S]*\})/);
        if (orderMatch) {
            try {
                const order = JSON.parse(orderMatch[1]);
                const { data: savedOrder } = await supabase.from('orders').insert([{
                    customer_phone: fromNumber,
                    items: order.items,
                    status: 'pending',
                    payment_status: 'unpaid',
                    delivery_type: order.delivery_type || 'pending_selection',
                    delivery_address: order.address || null,
                    business_name: selectedBusiness,
                    notes: order.notes || null,
                    total_amount: parseFloat(order.total) || null
                }]).select();

                await supabase.from('carts').delete()
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);

                // Generate and append Paystack link
                if (savedOrder && savedOrder.length > 0) {
                    const { initializePayment } = require('../services/paystack');
                    const customerEmail = fromNumber.replace('whatsapp:+', '') + '@delivagh.com';
                    const totalAmount = parseFloat(order.total) || 0;

                    if (totalAmount > 0) {
                        const payment = await initializePayment(
                            customerEmail,
                            totalAmount,
                            savedOrder[0].id,
                            fromNumber.replace('whatsapp:', '')
                        );
                        if (payment && payment.authorization_url) {
                            cleanResponse = cleanResponse + '\n\nPay here: ' + payment.authorization_url;
                            console.log('Payment link generated:', payment.authorization_url);
                        }
                    }
                }
            } catch (e) { console.log('Order/payment error:', e.message); }
        }
    }

    await supabase.from('conversation_history').insert([
        { customer_phone: fromNumber, business_name: selectedBusiness, role: 'user', content: incomingMsg }
    ]);

    const assistantContent = aiResponse.includes('ORDER:') ? cleanResponse + ' [ORDER_SAVED]' : cleanResponse;
    await supabase.from('conversation_history').insert([
        { customer_phone: fromNumber, business_name: selectedBusiness, role: 'assistant', content: assistantContent }
    ]);

    return cleanResponse;
}

async function processInBackground(incomingMsg, fromNumber) {
    try {
        const client = twilio(
            process.env.TWILIO_ACCOUNT_SID,
            process.env.TWILIO_AUTH_TOKEN
        );

        const msgLower = incomingMsg.toLowerCase();
        let replyMessage = '';

        // Get businesses
        const { data: businesses } = await supabase
            .from('registered_businesses')
            .select('*')
            .order('business_name', { ascending: true });

        // Get session
        const { data: sessionData } = await supabase
            .from('customer_sessions')
            .select('*')
            .eq('customer_phone', fromNumber)
            .order('created_at', { ascending: false })
            .limit(1);

        const activeSession = sessionData && sessionData.length > 0 ? sessionData[0] : null;
        const selectedBusiness = activeSession ? activeSession.business_name : null;

        // Get conversation history
        const { data: history } = await supabase
            .from('conversation_history')
            .select('*')
            .eq('customer_phone', fromNumber)
            .eq('business_name', selectedBusiness || '')
            .order('created_at', { ascending: true })
            .limit(6);

        const conversationHistory = history || [];

        // Get current cart
        const { data: cartData } = await supabase
            .from('carts')
            .select('*')
            .eq('customer_phone', fromNumber)
            .eq('business_name', selectedBusiness || '')
            .order('updated_at', { ascending: false })
            .limit(1);

        const currentCart = cartData && cartData.length > 0 ? cartData[0].items : [];

        if (!incomingMsg) {
            replyMessage = 'Welcome to DelivaGH! Send "Hi" to get started.';

        } else if (msgLower === 'hi' || msgLower === 'hello' || msgLower === 'start') {
            // Clear session, history and cart
            await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
            await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
            await supabase.from('carts').delete().eq('customer_phone', fromNumber);

            let bizList = 'Welcome to DelivaGH!\n\nPlease select a business:\n\n';
            businesses.forEach((biz, index) => {
                bizList += (index + 1) + '. ' + biz.business_name + '\n';
                if (biz.description) bizList += '   ' + biz.description + '\n';
                bizList += '\n';
            });
            bizList += 'Reply with the number or name of the business';
            replyMessage = bizList;

        } else if (msgLower === 'back') {
            await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
            await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
            await supabase.from('carts').delete().eq('customer_phone', fromNumber);

            let bizList = 'Please select a business:\n\n';
            businesses.forEach((biz, index) => {
                bizList += (index + 1) + '. ' + biz.business_name + '\n';
                if (biz.description) bizList += '   ' + biz.description + '\n';
                bizList += '\n';
            });
            bizList += 'Reply with the number or name of the business';
            replyMessage = bizList;

        } else if (!selectedBusiness) {
            const bizNames = businesses.map((b, i) => (i + 1) + '. ' + b.business_name).join('\n');

            const response = await groq.chat.completions.create({
                model: 'llama-3.3-70b-versatile',
                max_tokens: 50,
                messages: [
                    {
                        role: 'system',
                        content: 'You help identify which business a customer wants from this list:\n' + bizNames + '\n\nRespond with ONLY the exact business name from the list, nothing else. If you cannot determine which business they want, respond with "UNKNOWN".'
                    },
                    { role: 'user', content: incomingMsg }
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
                await supabase.from('carts').delete().eq('customer_phone', fromNumber);

                replyMessage = 'You selected ' + matchedBiz.business_name + '!\n\nHow can I help you? You can:\n- Ask to see our MENU\n- Place an order e.g. "I want 2 jollof rice"\n- Type BACK to choose a different business';
            }

        } else {
            // Get menu items
            const { data: menuItems } = await supabase
                .from('menus')
                .select('*')
                .eq('business_name', selectedBusiness)
                .eq('available', true);

            const aiResponse = await processMessage(
                incomingMsg,
                selectedBusiness,
                menuItems || [],
                conversationHistory,
                currentCart
            );

            console.log('AI Response:', aiResponse);

            // Save user message
            await supabase.from('conversation_history').insert([
                { customer_phone: fromNumber, business_name: selectedBusiness, role: 'user', content: incomingMsg }
            ]);

            // Handle CART_UPDATE action
            if (aiResponse.includes('CART_UPDATE:')) {
                const cartMatch = aiResponse.match(/CART_UPDATE:(\{.*?\})/s);
                if (cartMatch) {
                    try {
                        const cartAction = JSON.parse(cartMatch[1]);

                        // Check if cart exists
                        const { data: existingCart } = await supabase
                            .from('carts')
                            .select('*')
                            .eq('customer_phone', fromNumber)
                            .eq('business_name', selectedBusiness)
                            .limit(1);

                        const total = cartAction.items.reduce((sum, i) => sum + (i.price * i.qty), 0);

                        if (existingCart && existingCart.length > 0) {
                            await supabase.from('carts').update({
                                items: cartAction.items,
                                total: total,
                                updated_at: new Date().toISOString()
                            }).eq('id', existingCart[0].id);
                        } else {
                            await supabase.from('carts').insert([{
                                customer_phone: fromNumber,
                                business_name: selectedBusiness,
                                items: cartAction.items,
                                total: total
                            }]);
                        }
                        console.log('Cart updated successfully');
                    } catch (e) {
                        console.log('Cart parse error:', e.message);
                    }
                }
            }

            // Handle ORDER action
            if (aiResponse.includes('ORDER:')) {
                const orderMatch = aiResponse.match(/ORDER:(\{.*?\})/s);
                if (orderMatch) {
                    try {
                        const order = JSON.parse(orderMatch[1]);
                        await supabase.from('orders').insert([{
                            customer_phone: fromNumber,
                            items: order.items,
                            status: 'pending',
                            payment_status: 'unpaid',
                            delivery_type: order.delivery_type || 'pending_selection',
                            delivery_address: order.address || null,
                            business_name: selectedBusiness,
                            notes: order.notes || null,
                            total_amount: parseFloat(order.total) || null
                        }]);

                        // Clear cart after order is placed
                        await supabase.from('carts').delete()
                            .eq('customer_phone', fromNumber)
                            .eq('business_name', selectedBusiness);

                        console.log('Order saved successfully!');
                    } catch (e) {
                        console.log('Order parse error:', e.message);
                    }
                }
            }

            // Clean response - remove action tags
            let cleanResponse = aiResponse
                // Remove all action tags
                .replace(/CART_UPDATE:\{[\s\S]*?\}/g, '')
                .replace(/ORDER:\{[\s\S]*?\}/g, '')
                // Remove any leftover JSON objects
                .replace(/\{[\s\S]*?\}/g, '')
                // Remove any leftover JSON arrays
                .replace(/\[[\s\S]*?\]/g, '')
                // Remove system prompt leaks
                .replace(/CUSTOMER'S CURRENT CART:[\s\S]*?(?=\n\n|\n[A-Z]|$)/g, '')
                .replace(/MENU:[\s\S]*?(?=\n\n|\n[A-Z]|$)/g, '')
                .replace(/Cart Total:.*$/gm, '')
                // Clean up extra blank lines
                .replace(/\n{3,}/g, '\n\n')
                .trim();

            // Save assistant message
            let assistantContent = cleanResponse;
            if (aiResponse.includes('ORDER:')) {
                assistantContent = cleanResponse + ' [ORDER_SAVED]';
            }

            await supabase.from('conversation_history').insert([
                { customer_phone: fromNumber, business_name: selectedBusiness, role: 'assistant', content: assistantContent }
            ]);

            replyMessage = cleanResponse;
        }

        // Send reply
        await client.messages.create({
            from: process.env.TWILIO_WHATSAPP_NUMBER,
            to: fromNumber,
            body: replyMessage
        });

        console.log('Reply sent to ' + fromNumber);

    } catch (error) {
        console.log('Background error:', error.message);
        console.log('Stack:', error.stack);
        try {
            const client = twilio(
                process.env.TWILIO_ACCOUNT_SID,
                process.env.TWILIO_AUTH_TOKEN
            );
            await client.messages.create({
                from: process.env.TWILIO_WHATSAPP_NUMBER,
                to: fromNumber,
                body: 'Sorry, something went wrong. Please try again.'
            });
        } catch (e) {
            console.log('Failed to send error message:', e.message);
        }
    }
}

async function notifyCustomer(req, res) {
    const { customerPhone, orderId, status, deliveryType } = req.body;
    const axios = require('axios');

    let message = '';
    if (status === 'confirmed') {
        message = 'DelivaGH: Your order #' + orderId + ' has been confirmed! We are now preparing your order.';
    } else if (status === 'ready') {
        message = deliveryType === 'pickup'
            ? 'DelivaGH: Your order #' + orderId + ' is READY for pickup! Please come collect your order.'
            : 'DelivaGH: Your order #' + orderId + ' is on the way! Your rider is heading to you now.';
    } else if (status === 'delivered') {
        message = deliveryType === 'pickup'
            ? 'DelivaGH: Thank you for picking up order #' + orderId + '! We hope you enjoy it.'
            : 'DelivaGH: Your order #' + orderId + ' has been delivered! Enjoy your meal.';
    }

    // Send via whatsapp-web.js
    try {
        await axios.post('http://localhost:3001/send', {
            to: customerPhone,
            message
        });
        console.log('WhatsApp web notification sent to ' + customerPhone);
    } catch (e) {
        console.log('WhatsApp web notify error:', e.message);
    }

    // Send via Twilio
    try {
        const twilioClient = twilio(
            process.env.TWILIO_ACCOUNT_SID,
            process.env.TWILIO_AUTH_TOKEN
        );
        await twilioClient.messages.create({
            from: process.env.TWILIO_WHATSAPP_NUMBER,
            to: 'whatsapp:' + customerPhone,
            body: message
        });
        console.log('Twilio notification sent to ' + customerPhone);
    } catch (e) {
        console.log('Twilio notify error:', e.message);
    }

    res.json({ success: true });
}
async function handleBaileysMessage(req, res) {
    const incomingMsg = req.body.Body ? req.body.Body.trim() : '';
    const fromNumber = req.body.From;

    console.log('Baileys message from ' + fromNumber + ': ' + incomingMsg);

    // Process and return reply directly (not background)
    try {
        const reply = await getBotReply(incomingMsg, fromNumber);
        res.json({ reply });
    } catch (error) {
        console.log('Baileys handler error:', error.message);
        res.json({ reply: 'Sorry, something went wrong. Please try again.' });
    }
}

module.exports = { handleIncomingMessage, handleBaileysMessage, notifyCustomer };