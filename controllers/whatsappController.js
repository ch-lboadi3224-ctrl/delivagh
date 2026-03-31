const supabase = require('../services/supabase');
const twilio = require('twilio');
const { processMessage } = require('../services/ai');
const Groq = require('groq-sdk');
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

async function handleIncomingMessage(req, res) {
    const incomingMsg = req.body.Body ? req.body.Body.trim() : '';
    const fromNumber = req.body.From;

    console.log('Message from ' + fromNumber + ': ' + incomingMsg);

    // Respond to Twilio immediately to prevent timeout
    res.writeHead(200, { 'Content-Type': 'text/xml' });
    res.end('<Response></Response>');

    // Process message in background
    processInBackground(incomingMsg, fromNumber);
}

async function processInBackground(incomingMsg, fromNumber) {
    try {
        const client = twilio(
            process.env.TWILIO_ACCOUNT_SID,
            process.env.TWILIO_AUTH_TOKEN
        );

        const msgLower = incomingMsg.toLowerCase();
        let replyMessage = '';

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

        if (!incomingMsg) {
            replyMessage = 'Welcome to DelivaGH! Send "Hi" to get started.';

        } else if (msgLower === 'hi' || msgLower === 'hello' || msgLower === 'start') {
            await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
            await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);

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
                replyMessage = 'You selected ' + matchedBiz.business_name + '!\n\nHow can I help you? You can:\n- Ask to see our MENU\n- Place an order\n- Type BACK to choose a different business';
            }

        } else {
            const { data: menuItems } = await supabase
                .from('menus')
                .select('*')
                .eq('business_name', selectedBusiness)
                .eq('available', true);

            const aiResponse = await processMessage(
                incomingMsg,
                selectedBusiness,
                menuItems || [],
                conversationHistory
            );

            console.log('AI Response:', aiResponse);

            // Save user message
            await supabase.from('conversation_history').insert([
                { customer_phone: fromNumber, business_name: selectedBusiness, role: 'user', content: incomingMsg }
            ]);

            // Save assistant message with ORDER_SAVED marker if needed
            let assistantContent = aiResponse.replace(/ACTION:\{.*?\}/s, '').trim();
            if (aiResponse.includes('ACTION:') && aiResponse.includes('save_order')) {
                assistantContent = assistantContent + ' [ORDER_SAVED]';
            }
            await supabase.from('conversation_history').insert([
                { customer_phone: fromNumber, business_name: selectedBusiness, role: 'assistant', content: assistantContent }
            ]);

            // Check if AI wants to save an order
            if (aiResponse.includes('ACTION:')) {
                const actionMatch = aiResponse.match(/ACTION:(\{.*?\})/s);
                if (actionMatch) {
                    try {
                        const action = JSON.parse(actionMatch[1]);
                        if (action.type === 'save_order') {
                            await supabase.from('orders').insert([{
                                customer_phone: fromNumber,
                                items: action.items,
                                status: 'pending',
                                payment_status: 'unpaid',
                                delivery_type: action.delivery_type || 'pending_selection',
                                delivery_address: action.address || null,
                                business_name: selectedBusiness,
                                notes: action.notes || null
                            }]);
                            console.log('Order saved successfully!');
                        }
                    } catch (e) {
                        console.log('Action parse error:', e.message);
                    }
                }
            }

            replyMessage = assistantContent.replace('[ORDER_SAVED]', '').trim();
        }

        // Send reply via Twilio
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

    const client = twilio(
        process.env.TWILIO_ACCOUNT_SID,
        process.env.TWILIO_AUTH_TOKEN
    );

    let message = '';

    if (status === 'confirmed') {
        message = 'DelivaGH: Your order #' + orderId + ' has been confirmed by the vendor! We are now preparing your order.';
    } else if (status === 'ready') {
        if (deliveryType === 'pickup') {
            message = 'DelivaGH: Your order #' + orderId + ' is READY for pickup! Please come collect your order.';
        } else {
            message = 'DelivaGH: Your order #' + orderId + ' is on the way! Your rider is heading to you now.';
        }
    } else if (status === 'delivered') {
        if (deliveryType === 'pickup') {
            message = 'DelivaGH: Thank you for picking up order #' + orderId + '! We hope you enjoy it.';
        } else {
            message = 'DelivaGH: Your order #' + orderId + ' has been delivered! Enjoy your meal.';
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