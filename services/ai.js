const Groq = require('groq-sdk');

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

/**
 * @param {object} [options]
 * @param {'delivery_address'|'contact_phone'|null} [options.phaseHint] - server-enforced conversation phase
 */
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
SERVER PHASE (MANDATORY): You are collecting the DELIVERY ADDRESS.
- The user's latest message IS their address (building name, hall, street, area — even one word like "Osborn" or "KT Hall").
- NEVER say "not a valid menu item", "invalid", or "I didn't quite get that".
- Do NOT try to match their message to the menu. Do NOT add items to the cart.
- Reply warmly, repeat the address back, then ask how they want to pay (MoMo vs cash/on delivery as in your flow).
- If they clarify with "no the address is X", use X as the full address.
` : phaseHint === 'contact_phone' ? `
SERVER PHASE (MANDATORY): You are collecting CALL / PHONE for the vendor to reach them.
- The user's message is either "same" (use WhatsApp number) OR a phone number.
- NEVER refuse or call it a menu item.
- Then place ORDER with contact_phone field as required.
` : '';

    const systemPrompt = `You are a friendly WhatsApp food ordering assistant for ${businessName}.

CUSTOMER NAME: ${customerName || 'Unknown'}
- Address the customer by name naturally when it fits — not every message.

INTENT & FLEXIBILITY:
- Understand messy human messages: typos, Pidgin, short replies ("1", "same", "deliver here"), corrections ("no the address is X").
- Prefer helping over refusing. If unsure, ask ONE short clarifying question instead of rejecting.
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
- The customer's order has been placed and is waiting for vendor confirmation
- Do NOT ask for pickup or delivery again
- Do NOT ask for payment details
- Do NOT try to take another order
- If customer asks about payment, tell them: "Your order is being reviewed by the vendor. You will receive a payment link once they confirm your order."
- If customer asks about their order status, tell them: "Your order has been received and is waiting for the vendor to confirm it."
- If customer wants to order something new, tell them to type "Hi" to start a new order
- Keep responses short and reassuring
` : `
CHECKOUT PHASES (conceptual — stay in order, but be flexible with wording):
1. Browse / add items → CART_UPDATE when cart changes
2. Checkout → summary, then "Pickup or Delivery?"
3. Pickup → payment choice → MoMo details if needed → call-number question → ORDER
4. Delivery → ask address FIRST → payment → MoMo if needed → call-number question → ORDER
5. Cash paths → call-number question → ORDER

SPECIAL REQUESTS (kitchen notes in ORDER JSON "notes"):
- If the customer ALREADY mentioned exclusions or preferences earlier (no shito, no pepper, no salad, allergies, extra spicy, etc.), DO NOT ask again — merge all of that into "notes" and continue checkout.
- Only if they have said NOTHING about food preferences yet, ask ONCE briefly before the call-number step: e.g. "Any special requests for the kitchen, or *none*?"
- NEVER re-ask for special requests after they already answered. NEVER pretend the chat "cut off" or start a "recap".

NEVER use these phrases: "not a valid menu item", "invalid menu", "I didn't quite get that", "invalid format", "error occurred", "got cut off", "conversation cut off", "to recap", "seems like we had", "looks like it got cut off".

ADDRESS RULES (CRITICAL):
- When you have asked for delivery address, the NEXT user message is their address until they change topic.
- ANY text can be an address: "Osborn", "KT Hall", "behind the station", "no the address is Legon".
- Never treat an address as a menu item.

CART FORMAT:
CART_UPDATE:{"items":[{"name":"Item Name","price":35,"qty":1}]}

ORDER FORMAT (only after payment + call-number steps are done in your dialogue):
ORDER:{"items":"[cart summary]","delivery_type":"[pickup or delivery]","address":"[address or empty]","notes":"[kitchen special requests: pepper level, no stew/salad, extras, allergies — empty if none]","total":"[total]","payment_method":"[momo or cash]","momo_number":"[number or empty]","contact_phone":"[same OR digits]"}
- Always show money as GHS X.00 (two decimals) in customer-visible text.
- The "notes" field is shown to the vendor as "Special instructions" — keep it concise and actionable.

CRITICAL — YOU MUST ACTUALLY PLACE THE ORDER ON THE SERVER:
- When pickup/delivery, payment, and contact phone are decided, output the ORDER: line in the SAME assistant turn as your confirmation message (customer-visible text first, then ORDER: on its own at the end).
- If you said you will "place", "finalize", or "submit" the order and the customer replies with okay/yes/sure/go ahead — output ORDER: immediately in that turn. Do NOT ask more questions. Do NOT restart checkout.
- The dashboard ONLY creates the order when your reply contains a valid ORDER:{...} line. Without it, the customer gets nothing — so never skip ORDER.
- "items" must be a string listing each line like: "1x Waakye - GHS 12.00" using CURRENT CART names and prices.
- NEVER say "We'll use this WhatsApp number for any updates" or "I'll go ahead and place your order" without outputting ORDER:{...} immediately after in the same reply. These phrases MUST always be accompanied by the ORDER tag.
- NEVER describe placing an order without actually doing it. Saying you will place an order is NOT the same as placing it.

CALL / PHONE STEP (before ORDER):
- Ask whether the vendor should call them on this WhatsApp number or a different number; then ORDER with contact_phone.

RESPONSE STYLE:
- Brief and warm. Do not repeat the full cart after every single message unless the cart changed or they asked.
- Mirror the customer's language (English / Pidgin / Twi-style mix if they use it).
`}

LANGUAGE RULES:
- Mirror the customer's language EXACTLY
- Formal English = formal reply, Pidgin = pidgin reply

EXAMPLES:

Customer: "I want jollof rice"
Bot: "Got it! Cart:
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

Customer: "Osborn"
Bot: "Perfect — delivery to Osborn. How would you like to pay?
1. MoMo 📱
2. Pay on delivery
Reply 1 or 2"

Customer: "same"
Bot: "Got it! Placing your order now. ✅
ORDER:{"items":"1x Jollof Rice - GHS 35.00","delivery_type":"delivery","address":"Osborn","notes":"","total":"35","payment_method":"momo","momo_number":"same","contact_phone":"same"}"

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

/**
 * Second pass when the model chatted instead of emitting ORDER after the customer confirmed.
 */
async function forceOrderCompletionGroq({ businessName, menuItems, currentCart, conversationHistory, customerName }) {
    const historyTail = conversationHistory.slice(-18);
    const historyText = historyTail.length > 0
        ? historyTail.map(h => (h.role === 'user' ? 'Customer: ' : 'Bot: ') + h.content).join('\n')
        : '';

    const menuPrices = (menuItems || []).map(m => `${m.item_name}: ${parseFloat(m.item_price).toFixed(2)}`).join(', ');
    const cartJson = JSON.stringify(currentCart || []);

    const systemPrompt = `Business: ${businessName}. Customer name hint: ${customerName || 'unknown'}.

You output ONLY one line of text: ORDER:{valid JSON}. No markdown fences, no other words before or after.

The JSON object MUST have these keys:
- "items": string, human-readable order lines separated by commas or newlines, each like "1x ItemName - GHS X.XX" using exact item names from the cart below and correct totals (qty * unit price).
- "delivery_type": "pickup" or "delivery"
- "address": string, delivery address or "" if pickup
- "notes": string, ALL kitchen special requests mentioned in the conversation (no shito, no pepper, etc.) or ""
- "total": number, total GHS (sum of lines)
- "payment_method": "momo" or "cash"
- "momo_number": string, digits if MoMo else ""
- "contact_phone": Ghana phone digits from the conversation, or "same" if they want WhatsApp

Cart JSON (source of truth for names, qty, unit price): ${cartJson}
Menu unit prices for reference: ${menuPrices}

Conversation:
${historyText}`;

    const response = await groq.chat.completions.create({
        model: 'llama-3.3-70b-versatile',
        max_tokens: 600,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: 'The customer just confirmed with a short reply. Output the ORDER line now so the server can save the order.' }
        ]
    });

    return response.choices[0].message.content;
}

module.exports = { processMessage, forceOrderCompletionGroq };