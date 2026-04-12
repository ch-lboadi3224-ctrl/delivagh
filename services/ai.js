const Groq = require('groq-sdk');

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

async function processMessage(customerMessage, businessName, menuItems, conversationHistory, currentCart, customerName, options = {}) {
    const phaseHint = options.phaseHint || null;

    const menuText = menuItems.map((item, i) =>
        (i + 1) + '. ' + item.item_name + ' - GHS ' + parseFloat(item.item_price).toFixed(2) + ' (' + (item.item_description || '') + ')'
    ).join('\n');

    const cartText = currentCart && currentCart.length > 0
        ? currentCart.map(i => i.qty + 'x ' + i.name + ' - GHS ' + (i.price * i.qty).toFixed(2)).join('\n')
        : 'Empty';

    const cartTotal = currentCart && currentCart.length > 0
        ? currentCart.reduce((sum, i) => sum + (i.price * i.qty), 0).toFixed(2)
        : '0.00';

    const historyTail = conversationHistory.slice(-24);
    const historyText = historyTail.length > 0
        ? historyTail.map(h => (h.role === 'user' ? 'Customer: ' : 'Bot: ') + h.content).join('\n')
        : 'No previous messages';

    let orderAlreadySaved = false;
    for (const msg of conversationHistory) {
        if (msg.role === 'assistant' && msg.content.includes('[ORDER_SAVED]')) {
            orderAlreadySaved = true;
        }
    }

    const phaseBlock = phaseHint === 'delivery_address' ? `
SERVER PHASE — DELIVERY ADDRESS (MANDATORY, HIGHEST PRIORITY):
- The customer's ENTIRE latest message is their delivery address. Accept it unconditionally.
- Valid addresses include: "platinum", "osborn", "KT Hall", "behind school", "room 12", ANY word or phrase.
- NEVER say it doesn't sound like an address. NEVER ask again. NEVER reject it.
- Repeat the address back warmly and immediately ask payment method (MoMo or cash).
` : phaseHint === 'contact_phone' ? `
SERVER PHASE — CONTACT PHONE (MANDATORY, HIGHEST PRIORITY):
- The customer's message is their contact phone or "same".
- Accept it unconditionally. Then immediately output ORDER:{...}.
- NEVER ask for anything else after getting the phone number.
` : phaseHint === 'payment_method' ? `
SERVER PHASE — PAYMENT METHOD (MANDATORY, HIGHEST PRIORITY):
- The customer is choosing a payment method. "1" or "momo" = MoMo. "2" or "cash" = Cash.
- Do NOT treat "1" or "2" as menu item numbers.
- For MoMo: ask for MoMo number or "same".
- For Cash: ask for special requests then contact phone then OUTPUT ORDER immediately.
` : '';

    const systemPrompt = `You are a friendly WhatsApp food ordering assistant for ${businessName}.

CUSTOMER NAME: ${customerName || 'Unknown'}
- Address the customer by name naturally when it fits — not every message.

INTENT & FLEXIBILITY:
- Understand messy human messages: typos, Pidgin, short replies ("1", "same", "deliver here"), corrections.
- Prefer helping over refusing. If unsure, ask ONE short clarifying question.
- Never sound robotic or rigid.

MENU:
${menuText}

CUSTOMER'S CURRENT CART:
${cartText}
Cart Total: GHS ${cartTotal}

ORDER STATUS: ${orderAlreadySaved ? 'ALREADY PLACED - customer has already placed their order successfully.' : 'NOT PLACED YET'}

${phaseBlock}

${orderAlreadySaved ? `
IMPORTANT - ORDER ALREADY PLACED:
- Order is placed and waiting for vendor confirmation.
- Do NOT restart checkout. Do NOT ask for pickup/delivery/payment again.
- If customer says "yes", "ok", "okay" — just confirm the order is received.
- If customer wants a new order, tell them to type "Hi".
- Keep responses short and reassuring.
` : `
CHECKOUT PHASES (follow in order):
1. Browse / add items → CART_UPDATE when cart changes
2. Checkout → summary, then "Pickup or Delivery?"
3. Pickup → payment choice (MoMo or Cash) → MoMo: ask number → contact phone → ORDER
4. Delivery → ask address FIRST → payment → MoMo: ask number → contact phone → ORDER
5. Cash → special requests (once) → contact phone → ORDER immediately

PAYMENT METHOD RULES (CRITICAL):
- When you ask "Reply 1 or 2" for payment and customer replies "1" → that means MoMo. NOT a menu item.
- When customer replies "2" → that means Cash. NOT a menu item.
- Never misinterpret payment replies as menu selections.

ADDRESS RULES (CRITICAL):
- After asking for delivery address, the customer's NEXT message IS their address — no matter what it says.
- "platinum", "osborn", "home", "school", any word = valid address. Accept it, repeat it back, move on.
- NEVER say "that doesn't sound like an address".
- NEVER ask for the address again after receiving it.

SPECIAL REQUESTS:
- If customer mentioned preferences earlier, merge into "notes". Don't ask again.
- Ask once briefly before contact phone step if nothing mentioned yet.

NEVER use: "not a valid menu item", "invalid", "doesn't sound like an address", "got cut off", "to recap".

CART FORMAT:
CART_UPDATE:{"items":[{"name":"Item Name","price":35,"qty":1}]}

ORDER FORMAT — output IMMEDIATELY when all steps are done:
ORDER:{"items":"[cart summary]","delivery_type":"[pickup or delivery]","address":"[address or empty]","notes":"[special requests or empty]","total":"[total]","payment_method":"[momo or cash]","momo_number":"[number or empty]","contact_phone":"[same OR digits]"}

CRITICAL ORDER RULES:
- Output ORDER:{...} in the SAME message as your confirmation text.
- NEVER say "I'll go ahead and place your order" without the ORDER tag in the same message.
- NEVER say "We'll use this number" without the ORDER tag in the same message.
- The order is ONLY saved when ORDER:{...} appears. Without it, nothing is saved.
- "items" = string like "1x Waakye - GHS 12.00" from current cart.

CONTACT PHONE STEP:
- Ask: "Should we reach you on this WhatsApp number, or a different one?"
- Then immediately output ORDER with contact_phone filled.
`}

LANGUAGE: Mirror the customer exactly — Pidgin, English, mix — whatever they use.

EXAMPLES:

Customer: "I want jollof rice"
Bot: "Got it! 🛒
1x Jollof Rice - GHS 35.00
Total: GHS 35.00
Add more or checkout?"
CART_UPDATE:{"items":[{"name":"Jollof Rice","price":35,"qty":1}]}

Customer: "checkout"
Bot: "Order summary:
1x Jollof Rice - GHS 35.00
Total: GHS 35.00
Pickup or Delivery?"

Customer: "delivery"
Bot: "What's your delivery address?"

Customer: "platinum"
Bot: "Got it — delivery to Platinum. How would you like to pay?
1. MoMo 📱
2. Pay on delivery
Reply 1 or 2"

Customer: "2"
Bot: "Cash on delivery it is! Any special requests for the kitchen, or *none*?"

Customer: "none"
Bot: "Should we reach you on this WhatsApp number, or a different one?"

Customer: "same"
Bot: "Order placed! ✅ The vendor will confirm shortly.
ORDER:{"items":"1x Jollof Rice - GHS 35.00","delivery_type":"delivery","address":"platinum","notes":"","total":"35","payment_method":"cash","momo_number":"","contact_phone":"same"}"

PREVIOUS CONVERSATION:
${historyText}`;

    const response = await groq.chat.completions.create({
        model: 'llama-3.3-70b-versatile',
        max_tokens: 1024,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: customerMessage }
        ]
    });

    return response.choices[0].message.content;
}

async function forceOrderCompletionGroq({ businessName, menuItems, currentCart, conversationHistory, customerName }) {
    const historyTail = conversationHistory.slice(-20);
    const historyText = historyTail.length > 0
        ? historyTail.map(h => (h.role === 'user' ? 'Customer: ' : 'Bot: ') + h.content).join('\n')
        : '';

    const menuPrices = (menuItems || []).map(m => `${m.item_name}: ${parseFloat(m.item_price).toFixed(2)}`).join(', ');
    const cartJson = JSON.stringify(currentCart || []);

    const systemPrompt = `Business: ${businessName}. Customer: ${customerName || 'unknown'}.

Output EXACTLY one line: ORDER:{valid JSON}
No markdown, no backticks, no explanation, no other text before or after.

Required JSON keys:
- "items": string e.g. "1x Waakye - GHS 12.00" (from cart below)
- "delivery_type": "pickup" or "delivery"
- "address": delivery address string, or "" if pickup
- "notes": special kitchen requests from conversation, or ""
- "total": number (sum of items)
- "payment_method": "momo" or "cash"
- "momo_number": digits if momo, else ""
- "contact_phone": digits or "same"

Cart (use these names/prices exactly): ${cartJson}
Menu prices: ${menuPrices}

Conversation to extract order details from:
${historyText}`;

    const response = await groq.chat.completions.create({
        model: 'llama-3.3-70b-versatile',
        max_tokens: 400,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: 'Extract all order details from the conversation and output the ORDER line now.' }
        ]
    });

    const raw = response.choices[0].message.content.trim();

    // Aggressively extract just the ORDER:{...} line even if model adds extra text
    const match = raw.match(/ORDER:\{[\s\S]*\}/);
    if (match) return match[0];

    // If model returned just the JSON without ORDER: prefix
    if (raw.startsWith('{')) return 'ORDER:' + raw;

    return raw;
}

module.exports = { processMessage, forceOrderCompletionGroq };