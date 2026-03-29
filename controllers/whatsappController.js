const supabase = require('../services/supabase');
const twilio = require('twilio');
const { processMessage } = require('../services/ai');
const Groq = require('groq-sdk');
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

async function handleIncomingMessage(req, res) {
    const incomingMsg = req.body.Body ? req.body.Body.trim() : '';
    const fromNumber = req.body.From;

    console.log('Message from ' + fromNumber + ': ' + incomingMsg);

    let replyMessage = '';
    const msgLower = incomingMsg.toLowerCase();

    try {
        // Get all registered businesses
        const { data: businesses } = await supabase
            .from('registered_businesses')
            .select('*')
            .order('business_name', { ascending: true });

        // Check active session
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
            .limit(10);

        const conversationHistory = history || [];

        if (!incomingMsg) {
            replyMessage = 'Welcome to DelivaGH! Send "Hi" to get started.';

        } else if (msgLower === 'hi' || msgLower === 'hello' || msgLower === 'start') {
            // Clear old session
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
            // Clear session and history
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
            // Use AI to understand which business the customer wants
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

                replyMessage = 'You selected ' + matchedBiz.business_name + '!\n\nHow can I help you? You can:\n- Ask to see our MENU\n- Place an order e.g. "I want 2 jollof rice"\n- Type BACK to choose a different business';
            }

        } else {
            // Customer has selected a business - use AI to handle everything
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

            // Save to conversation history
            await supabase.from('conversation_history').insert([
                { customer_phone: fromNumber, business_name: selectedBusiness, role: 'user', content: incomingMsg },
                { customer_phone: fromNumber, business_name: selectedBusiness, role: 'assistant', content: aiResponse }
            ]);

            // Check if AI wants to save an order
            if (aiResponse.includes('ACTION:')) {
                const actionMatch = aiResponse.match(/ACTION:({.*})/);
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
                        }
                        }
                    } catch (e) {
                        console.log('Action parse error:', e.message);
                    }
                }
                replyMessage = aiResponse.replace(/ACTION:{.*}/, '').trim();
            } else {
                replyMessage = aiResponse;
            }
        }

    } catch (error) {
        console.log('Full error:', error);
        replyMessage = 'Sorry, something went wrong: ' + error.message;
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