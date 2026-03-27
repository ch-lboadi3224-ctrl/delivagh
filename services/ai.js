const Groq = require('groq-sdk');

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

async function processMessage(customerMessage, businessName, menuItems, conversationHistory) {
    const menuText = menuItems.map((item, i) =>
        (i + 1) + '. ' + item.item_name + ' - GHS ' + item.item_price + ' (' + (item.item_description || '') + ')'
    ).join('\n');

    const systemPrompt = `You are a friendly WhatsApp ordering assistant for ${businessName}, a food business in Ghana.

Your job is to help customers:
1. View the menu
2. Place orders
3. Choose pickup or delivery
4. Provide delivery address

Current Menu for ${businessName}:
${menuText}

Rules:
- Be friendly, warm and conversational like a Ghanaian food vendor
- Understand natural language - if someone says "gimme jollof" or "I want waakye" treat it as an order
- When customer wants to order, confirm the items and ask PICKUP or DELIVERY
- Keep responses short and clear - this is WhatsApp
- Always respond in a friendly tone
- If customer asks for something not on the menu, politely say it is not available
- When an order is ready to be saved, add this JSON on the last line:
  ACTION:{"type":"save_order","items":"[order details]","delivery_type":"[pickup/delivery/pending_selection]","address":"[address or empty]"}
- For menu requests respond normally and add ACTION:{"type":"show_menu"}
- For general chat just respond normally with no ACTION`;

    const messages = conversationHistory.map(h => ({
        role: h.role,
        content: h.content
    }));

    messages.push({
        role: 'user',
        content: customerMessage
    });

    const response = await groq.chat.completions.create({
        model: 'llama-3.3-70b-versatile', ,
        max_tokens: 500,
        messages: [
            { role: 'system', content: systemPrompt },
            ...messages
        ]
    });

    return response.choices[0].message.content;
}

module.exports = { processMessage };