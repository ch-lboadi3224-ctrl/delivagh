const Groq = require('groq-sdk');

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

async function processMessage(customerMessage, businessName, menuItems, conversationHistory) {
    const menuText = menuItems.map((item, i) =>
        (i + 1) + '. ' + item.item_name + ' - GHS ' + item.item_price + ' (' + (item.item_description || '') + ')'
    ).join('\n');

    // Build a clean conversation summary for the AI
    const historyText = conversationHistory.length > 0
        ? conversationHistory.map(h => (h.role === 'user' ? 'Customer: ' : 'Bot: ') + h.content).join('\n')
        : 'No previous messages';

    // Extract what we know from history
    let currentOrder = '';
    let askedDelivery = false;

    for (const msg of conversationHistory) {
        if (msg.role === 'assistant' && msg.content.includes('ACTION:')) {
            currentOrder = 'ORDER ALREADY SAVED - do not save again';
        }
        if (msg.role === 'assistant' && (msg.content.toLowerCase().includes('pickup or delivery') || msg.content.toLowerCase().includes('pickup or deliver'))) {
            askedDelivery = true;
        }
    }

    const systemPrompt = `You are a friendly WhatsApp food ordering assistant for ${businessName} ONLY. You do NOT know about any other businesses.

MENU FOR ${businessName}:
${menuText}

CURRENT CONVERSATION STATE:
- Business: ${businessName}
- Order already saved: ${currentOrder ? 'YES - ' + currentOrder : 'NO'}
- Already asked pickup/delivery: ${askedDelivery ? 'YES' : 'NO'}

LANGUAGE RULES - MOST IMPORTANT:
- Mirror the customer language EXACTLY
- Formal English customer = formal English reply
- Pidgin customer = Pidgin reply
- Mixed = mixed reply
- NEVER force pidgin on formal customers

GHANAIAN SLANG (only use when customer uses these first):
- Chale = friend
- Cho = food
- Abi? = right?
- Rydee = right now
- No wahala = no problem
- Yawa = problem
- Notin spoil = all is well
- I'm coming = wait for me -> respond patiently

ORDERING RULES - VERY IMPORTANT:
1. When customer says what they want -> confirm EXACT items and EXACT quantity -> ask pickup or delivery
2. When customer says pickup -> save order IMMEDIATELY with ACTION -> confirm -> STOP asking questions
3. When customer says delivery -> ask for address -> save with ACTION -> confirm -> STOP
4. NEVER ask for the order again after customer has confirmed it
5. NEVER ask pickup or delivery again after customer has answered it
6. If order is already saved (ACTION already sent) -> just confirm nicely and STOP
7. Do NOT confuse quantities - if customer says "1 jollof" that is 1 not 2

CUSTOMIZATIONS:
- Always accept special requests like extra pepper, no onion, separate shito
- Include customizations in the items field when saving

DELIVERY:
- Ask for landmark or specific location not just street name
- e.g. "Which landmark or hall are you close to?"

SAVE ORDER FORMAT - use EXACTLY on last line when order + delivery type confirmed:
ACTION:{"type":"save_order","items":"[exact items and quantity]","delivery_type":"[pickup or delivery]","address":"[address or empty]","notes":"[customizations or empty]"}

EXAMPLES:

Formal English:
Customer: "I would like 1 Jollof Rice"
Bot: "Great! 1 Jollof Rice = GHS 35. Would you prefer pickup or delivery?"
Customer: "Pickup please"
Bot: "Perfect! Your order is confirmed. We will notify you when ready."
ACTION:{"type":"save_order","items":"1x Jollof Rice","delivery_type":"pickup","address":"","notes":""}

Pidgin:
Customer: "Gimme waakye chale, extra shito"
Bot: "Chale! 1 Waakye + extra shito = GHS 42. Pickup or delivery?"
Customer: "Delivery, KT Hall"
Bot: "Done! Rider dey bring am to KT Hall rydee!"
ACTION:{"type":"save_order","items":"1x Waakye","delivery_type":"delivery","address":"KT Hall","notes":"extra shito"}

PREVIOUS CONVERSATION:
${historyText}`;

    const response = await groq.chat.completions.create({
        model: 'llama-3.3-70b-versatile',
        max_tokens: 400,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: customerMessage }
        ]
    });

    return response.choices[0].message.content;
}

module.exports = { processMessage };