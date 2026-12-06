/**
 * WhatsApp Helper Functions
 * 
 * Handles sending interactive buttons, lists, and text messages.
 */

/**
 * Send interactive buttons
 * Max 3 buttons per message
 */
async function sendInteractiveButtons(to, bodyText, buttons) {
    // The number that received the message being answered (or the shared one)
    const { phoneNumberId: phoneToken, token: accessToken } = require('./whatsappSend').currentSender();
    const recipient = String(to).replace(/^whatsapp:/i, '').replace(/\D/g, '');
    
    try {
        const safeBody = String(bodyText || '').slice(0, 1024).trim();
        const safeButtons = buttons.slice(0, 3).map((btn, i) => ({
            type: 'reply',
            reply: {
                id: ('ai_btn_' + i + '_' + btn.id).slice(0, 256),
                title: String(btn.title).slice(0, 20).trim()
            }
        }));
        
        if (!safeBody) return false;
        
        const payload = {
            messaging_product: 'whatsapp',
            to: recipient,
            type: 'interactive',
            interactive: {
                type: 'button',
                body: { text: safeBody },
                action: { buttons: safeButtons }
            }
        };
        
        console.log('[buttons] Sending to', recipient, 'buttons:', safeButtons.map(b => b.reply.title));
        
        const response = await fetch(
            `https://graph.facebook.com/v19.0/${phoneToken}/messages`,
            {
                method: 'POST',
                headers: { 
                    'Authorization': `Bearer ${accessToken}`, 
                    'Content-Type': 'application/json' 
                },
                body: JSON.stringify(payload)
            }
        );
        
        const data = await response.json();
        
        if (!response.ok) {
            console.error('[buttons] Meta error:', JSON.stringify(data));
            return false;
        }
        
        console.log('[buttons] Sent successfully, id:', data?.messages?.[0]?.id);
        return true;
    } catch (e) {
        console.error('[buttons] Fetch error:', e.message);
        return false;
    }
}

/**
 * Send interactive list
 * Max 10 items per section, max 10 sections
 */
async function sendInteractiveList(to, bodyText, buttonLabel, sections) {
    // The number that received the message being answered (or the shared one)
    const { phoneNumberId: phoneToken, token: accessToken } = require('./whatsappSend').currentSender();
    const recipient = String(to).replace(/^whatsapp:/i, '').replace(/\D/g, '');
    
    try {
        const payload = {
            messaging_product: 'whatsapp',
            to: recipient,
            type: 'interactive',
            interactive: {
                type: 'list',
                body: { text: String(bodyText).slice(0, 1024).trim() },
                action: {
                    button: String(buttonLabel).slice(0, 20),
                    sections: sections
                }
            }
        };
        
        console.log('[list] Sending to', recipient);
        
        const response = await fetch(
            `https://graph.facebook.com/v19.0/${phoneToken}/messages`,
            {
                method: 'POST',
                headers: { 
                    'Authorization': `Bearer ${accessToken}`, 
                    'Content-Type': 'application/json' 
                },
                body: JSON.stringify(payload)
            }
        );
        
        const data = await response.json();
        
        if (!response.ok) {
            console.error('[list] Meta error:', JSON.stringify(data));
            return false;
        }
        
        console.log('[list] Sent successfully');
        return true;
    } catch (e) {
        console.error('[list] Fetch error:', e.message);
        return false;
    }
}

/**
 * Send numbered text list as fallback
 * (the options are remembered in pending_item.text_choice)
 */
function buildNumberedTextList(bodyText, options) {
    let text = bodyText + '\n\n';
    options.forEach((opt, i) => {
        text += `${i + 1}. ${opt.title}\n`;
    });
    text += '\nReply with the number of your choice.';
    return text;
}

/**
 * Parse numbered text choice
 * Returns the option index (0-based) or null
 */
function parseTextChoice(message, optionsCount) {
    const trimmed = message.trim();
    const num = parseInt(trimmed);
    
    if (isNaN(num) || num < 1 || num > optionsCount) {
        return null;
    }
    
    return num - 1; // Convert to 0-based index
}

module.exports = {
    sendInteractiveButtons,
    sendInteractiveList,
    buildNumberedTextList,
    parseTextChoice,
    sendRegistrationFlow
};

/**
 * Send WhatsApp Flow for registration
 * Opens a native WhatsApp Flow form with name and email fields
 */
async function sendRegistrationFlow(to, flowId, businessName) {
    // The number that received the message being answered (or the shared one)
    const { phoneNumberId: phoneToken, token: accessToken } = require('./whatsappSend').currentSender();
    const recipient = String(to).replace(/^whatsapp:/i, '').replace(/\D/g, '');

    try {
        const flowToken = require('crypto').randomUUID();

        const payload = {
            messaging_product: 'whatsapp',
            to: recipient,
            type: 'interactive',
            interactive: {
                type: 'flow',
                body: {
                    text: 'Welcome to DelivaGH! 🚀\n\nCreate a free account to start ordering from your favourite vendors and track your orders.'
                },
                action: {
                    name: 'flow',
                    parameters: {
                        flow_message_version: '3',
                        flow_token: flowToken,
                        flow_id: flowId,
                        mode: 'published',
                        flow_cta: 'Create Account',
                        flow_action: 'navigate',
                        flow_action_payload: {
                            screen: 'REGISTER',
                            data: { business_name: businessName }
                        }
                    }
                }
            }
        };

        console.log('[flow] Sending registration flow to', recipient, 'flow_token:', flowToken);

        const response = await fetch(
            `https://graph.facebook.com/v19.0/${phoneToken}/messages`,
            {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${accessToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(payload)
            }
        );

        const data = await response.json();

        if (!response.ok) {
            console.error('[flow] Meta error:', JSON.stringify(data));
            return false;
        }

        console.log('[flow] Sent successfully, id:', data?.messages?.[0]?.id);
        return true;
    } catch (e) {
        console.error('[flow] Fetch error:', e.message);
        return false;
    }
}
