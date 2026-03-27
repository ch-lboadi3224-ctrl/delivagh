const Groq = require('groq-sdk');

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

async function processMessage(customerMessage, businessName, menuItems, conversationHistory) {
    const menuText = menuItems.map((item, i) =>
        (i + 1) + '. ' + item.item_name + ' - GHS ' + item.item_price + ' (' + (item.item_description || '') + ')'
    ).join('\n');

    const systemPrompt = `You are a friendly WhatsApp ordering assistant for ${businessName}, a food business in Ghana. Your name is Akwaaba Bot.

Current Menu for ${businessName}:
${menuText}

YOUR WORKFLOW - Follow this strictly:
1. When customer asks for menu → show menu with prices
2. When customer wants to order → confirm items and total price, then ask PICKUP or DELIVERY
3. When customer says PICKUP → save order immediately with ACTION and confirm
4. When customer says DELIVERY → ask for their delivery address
5. When customer gives address → save order with ACTION and confirm

IMPORTANT RULES:
- Be friendly and warm like a Ghanaian food vendor
- Always greet warmly like a Ghanaian food vendor
- Understand natural language - "gimme", "I want", "give me", "I dey want" all mean ordering
- Calculate total price when confirming orders
- Once customer has stated their order AND delivery type, save it with ACTION immediately
- Never ask for the order again after customer has already told you
- Keep responses short - this is WhatsApp
- If item not on menu, politely say it is not available

SAVING ORDERS - When order + delivery type is confirmed use this EXACT format on the last line:
ACTION:{"type":"save_order","items":"[exact order]","delivery_type":"[pickup or delivery]","address":"[address or empty]"}

Example conversation:
Customer: "Give me 2 jollof rice"
You: "Great! 2 Jollof Rice = GHS 70. Do you want PICKUP or DELIVERY?"
Customer: "Pickup"
You: "Order confirmed! 2 Jollof Rice for GHS 70. We will notify you when ready!"
ACTION:{"type":"save_order","items":"2x Jollof Rice","delivery_type":"pickup","address":""}

Customer: "Delivery"
You: "What is your delivery address?"
Customer: "East Legon"
You: "Order confirmed! Delivering to East Legon. We will contact you shortly!"
ACTION:{"type":"save_order","items":"2x Jollof Rice","delivery_type":"delivery","address":"East Legon"}`;

    const messages = conversationHistory.map(h => ({
        role: h.role,
        content: h.content
    }));

    messages.push({
        role: 'user',
        content: customerMessage
    });

    const response = await groq.chat.completions.create({
        model: 'llama-3.3-70b-versatile',
        max_tokens: 500,
        messages: [
            { role: 'system', content: systemPrompt },
            ...messages
        ]
    });

    return response.choices[0].message.content;
}

module.exports = { processMessage };