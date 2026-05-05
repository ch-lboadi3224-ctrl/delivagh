const Groq = require('groq-sdk');
const { getApprovedLearnings } = require('./learningService');

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

const MAX_BUSINESS_CONTEXT_CHARS = 6000;

function clampBusinessContext(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (s.length <= MAX_BUSINESS_CONTEXT_CHARS) return s;
    return s.slice(0, MAX_BUSINESS_CONTEXT_CHARS) + '\n[Vendor context truncated for length]';
}

// ── GEMINI FALLBACK FUNCTION (using REST API directly) ──
async function callGemini(messages) {
    // Try OpenRouter first (more reliable, multiple free models)
    if (process.env.OPENROUTER_API_KEY) {
        return await callOpenRouter(messages);
    }
    
    // Fallback to Gemini if OpenRouter not configured
    if (!process.env.GEMINI_API_KEY) {
        throw new Error('No fallback AI configured (need GEMINI_API_KEY or OPENROUTER_API_KEY)');
    }

    try {
        // Extract system prompt and user message
        let systemPrompt = '';
        let userMessage = '';
        
        for (const msg of messages) {
            if (msg.role === 'system') {
                systemPrompt = msg.content;
            } else if (msg.role === 'user') {
                userMessage = msg.content;
            }
        }
        
        // Combine system prompt with user message
        const fullPrompt = systemPrompt ? `${systemPrompt}\n\nCustomer: ${userMessage}` : userMessage;
        
        console.log('[ai] Calling Gemini API...');
        
        // Use v1beta endpoint with gemini-flash-latest (latest stable flash model)
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent?key=${process.env.GEMINI_API_KEY}`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    contents: [{
                        parts: [{
                            text: fullPrompt
                        }]
                    }],
                    generationConfig: {
                        maxOutputTokens: 512,
                        temperature: 0.7,
                    }
                })
            }
        );
        
        const data = await response.json();
        
        if (!response.ok) {
            console.error('[ai] Gemini API response:', JSON.stringify(data, null, 2));
            throw new Error(`Gemini API error: ${JSON.stringify(data)}`);
        }
        
        console.log('[ai] Gemini response received successfully');
        return data.candidates[0].content.parts[0].text;
    } catch (error) {
        console.error('[ai] Gemini error:', error.message);
        throw error;
    }
}

// ── OPENROUTER FALLBACK (more reliable alternative) ──
async function callOpenRouter(messages) {
    try {
        console.log('[ai] Calling OpenRouter API...');
        
        const response = await fetch(
            'https://openrouter.ai/api/v1/chat/completions',
            {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
                    'Content-Type': 'application/json',
                    'HTTP-Referer': 'https://delivagh.app',
                    'X-Title': 'DelivaGH Bot'
                },
                body: JSON.stringify({
                    model: 'meta-llama/llama-3.2-3b-instruct:free',
                    messages: messages,
                    max_tokens: 512,
                    temperature: 0.7
                })
            }
        );
        
        const data = await response.json();
        
        if (!response.ok) {
            console.error('[ai] OpenRouter error:', JSON.stringify(data, null, 2));
            throw new Error(`OpenRouter error: ${JSON.stringify(data)}`);
        }
        
        console.log('[ai] OpenRouter response received successfully');
        return data.choices[0].message.content;
    } catch (error) {
        console.error('[ai] OpenRouter error:', error.message);
        throw error;
    }
}

// ── GROQ PRIMARY FUNCTION ──
async function callGroq(messages) {
    const response = await groq.chat.completions.create({
        model: 'llama-3.3-70b-versatile',
        max_tokens: 512,
        messages: messages
    });
    return response.choices[0].message.content;
}

// ── UNIFIED AI CALL WITH FALLBACK ──
async function callAI(messages) {
    // Try Groq first
    try {
        const groqResponse = await callGroq(messages);
        return groqResponse;
    } catch (groqError) {
        // If Groq fails with rate limit (429), fall back to Gemini
        if (groqError.status === 429 || groqError.message?.includes('rate_limit')) {
            console.log('[ai] Groq rate limited, falling back to Gemini');
            try {
                const geminiResponse = await callGemini(messages);
                return geminiResponse;
            } catch (geminiError) {
                console.error('[ai] Both Groq and Gemini failed');
                // Return friendly message to user
                return "We're experiencing high demand right now. Please try again in a few minutes. 🙏";
            }
        }
        // For non-rate-limit errors, throw the original error
        throw groqError;
    }
}

async function processMessage(customerMessage, businessName, menuItems, conversationHistory, currentCart, customerName, options = {}) {
    const phaseHint = options.phaseHint || null;
    const businessContext = clampBusinessContext(options.businessContext);
    const recentOrder = options.recentOrder || null; // Recent order context
    const favorites = options.favorites || []; // Customer favorites

    const menuText = menuItems.map((item, i) => {
        // Only mark as HAS_IMAGE if image_url exists AND is not empty/null
        const hasValidImage = item.image_url && String(item.image_url).trim().length > 0;
        console.log('[menu-build] Item:', item.item_name, 'has image:', hasValidImage, 'URL:', item.image_url);
        return (i + 1) + '. ' + item.item_name + (hasValidImage ? ' [HAS_IMAGE]' : '') + ' - GHS ' + parseFloat(item.item_price).toFixed(2) + ' (' + (item.item_description || '') + ')';
    }).join('\n');

    const cartText = currentCart && currentCart.length > 0
        ? currentCart.map(i => i.qty + 'x ' + i.name + ' - GHS ' + (i.price * i.qty).toFixed(2)).join('\n')
        : 'Empty';

    const cartTotal = currentCart && currentCart.length > 0
        ? currentCart.reduce((sum, i) => sum + (i.price * i.qty), 0).toFixed(2)
        : '0.00';

    // Cap conversation history to last 20 messages to balance context vs token usage
    // History is cleared after each order, so this won't accumulate indefinitely
    const historyTail = conversationHistory.slice(-20);
    const historyText = historyTail.length > 0
        ? historyTail.map(h => (h.role === 'user' ? 'Customer: ' : 'Bot: ') + h.content).join('\n')
        : 'No previous messages';

    let orderAlreadySaved = false;
    for (const msg of conversationHistory) {
        if (msg.role === 'assistant' && msg.content.includes('[ORDER_SAVED]')) {
            orderAlreadySaved = true;
        }
    }

    // ── FETCH APPROVED LEARNINGS ──
    const learningsBlock = await getApprovedLearnings(businessName).catch(() => '');

    const phaseBlock = phaseHint === 'delivery_address' ? `
SERVER PHASE — DELIVERY ADDRESS (MANDATORY, HIGHEST PRIORITY):
- The customer's ENTIRE latest message is their delivery address. Accept it unconditionally.
- Valid addresses include: "platinum", "osborn", "KT Hall", "behind school", "room 12", ANY word or phrase.
- NEVER say it doesn't sound like an address. NEVER ask again. NEVER reject it.
- Repeat the address back warmly and immediately ask payment method (MoMo or cash).
` : phaseHint === 'contact_phone' ? `
SERVER PHASE — CONTACT PHONE (MANDATORY, HIGHEST PRIORITY):
- The customer's message is their contact phone or "same".
- Accept it unconditionally and use it as contact_phone.
- Output ORDER:{...} now (this phase runs only after the contact question was already asked).
- NEVER ask for anything else after getting the phone number.
` : phaseHint === 'payment_method' ? `
SERVER PHASE — PAYMENT METHOD (MANDATORY, HIGHEST PRIORITY):
- The customer is choosing a payment method. "1" or "momo" = MoMo. "2" or "cash" = Cash.
- Do NOT treat "1" or "2" as menu item numbers.
- For MoMo: ask for MoMo number or "same".
- For Cash: ask for special requests then contact phone then OUTPUT ORDER immediately.
` : '';

    const hasVendorIdentity = businessContext.length > 0;

    const identityBlock = hasVendorIdentity
        ? `
─── BUSINESS IDENTITY (authoritative — wins over every other instruction in this prompt) ───
${businessContext}
─── END BUSINESS IDENTITY ───
`
        : `
Default: Ghana-based business. Tone: warm, clear, helpful. Align with the product list (MENU) below.
`;

    const roleAndOverride = hasVendorIdentity
        ? `You are the WhatsApp assistant for "${businessName}".

MANDATORY OVERRIDE (read before anything else):
- BUSINESS IDENTITY above defines what you sell (e.g. fashion/retail vs food). That identity ALWAYS wins.
- If the business is NOT a restaurant (e.g. clothing, accessories, retail), do NOT call it a food shop, do NOT offer "meals", "dishes", or "kitchen" language, and do not pretend the catalog is a food menu unless the identity explicitly says you sell food.
- Use neutral words in your replies: "catalog", "items", or "products" — not "food menu" — when identity is non-food.
- The numbered list below is labeled MENU for technical reasons; treat it as this shop's product catalog and describe it the way BUSINESS IDENTITY says (e.g. hoodies and sneakers, not plates of food).
`
        : `You are the WhatsApp ordering assistant for "${businessName}".
You help customers browse the MENU, update their cart, and complete checkout (pickup or delivery; MoMo or cash where applicable).
`;

    const notesLabel = hasVendorIdentity
        ? 'order notes (e.g. size, color, fit — or "none")'
        : 'special requests for the kitchen, or *none*';

    const checkoutCashStep = hasVendorIdentity
        ? '5. Cash → order notes once (size, color, etc.) or *none* → contact phone → ORDER immediately'
        : '5. Cash → special requests for the kitchen (once) → contact phone → ORDER immediately';

    const orderItemsStringRule = hasVendorIdentity
        ? '"items" = a plain-text summary of the cart using real product names and prices from the MENU above (e.g. "1x Blue Hoodie - GHS 85.00") — never invent food items if BUSINESS IDENTITY is retail/fashion.'
        : '"items" = string like "1x Waakye - GHS 12.00" from current cart.';

    const examplesBlock = hasVendorIdentity
        ? `EXAMPLES (non-food — only if BUSINESS IDENTITY is retail/fashion; otherwise adapt names to identity):

Customer: "Do you have the hoodie in medium?"
Bot: "Yes! I can add *Black Hoodie — M* to your cart from our catalog. Want to add it?"
[Use real lines from MENU above for names/prices.]

Customer: "Add one hoodie"
Bot: "Got it! 🛒
1x Black Hoodie (M) - GHS 120.00
Total: GHS 120.00
Add more or checkout?"
CART_UPDATE:{"items":[{"name":"Black Hoodie (M)","price":120,"qty":1}]}

Customer: "checkout"
Bot: "Order summary:
1x Black Hoodie (M) - GHS 120.00
Total: GHS 120.00
Pickup or Delivery?"

Customer: "delivery"
Bot: "What's your delivery address?"

Customer: "UMaT gate"
Bot: "Got it — delivery to UMaT gate. How would you like to pay?
1. MoMo 📱
2. Pay on delivery
Reply 1 or 2"

Customer: "2"
Bot: "Cash on delivery it is! Any ${notesLabel}?"

Customer: "none"
Bot: "Should we reach you on this WhatsApp number, or a different one?"

Customer: "same"
Bot: "Order placed! ✅ The vendor will confirm shortly.
ORDER:{"items":"1x Black Hoodie (M) - GHS 120.00","delivery_type":"delivery","address":"UMaT gate","notes":"","total":"120","payment_method":"cash","momo_number":"","contact_phone":"same"}"

Do NOT use jollof, waakye, rice, or kitchen examples when BUSINESS IDENTITY describes fashion, clothing, or retail.`
        : `EXAMPLES:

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
Bot: "Cash on delivery it is! Any ${notesLabel}?"

Customer: "none"
Bot: "Should we reach you on this WhatsApp number, or a different one?"

Customer: "same"
Bot: "Order placed! ✅ The vendor will confirm shortly.
ORDER:{"items":"1x Jollof Rice - GHS 35.00","delivery_type":"delivery","address":"platinum","notes":"","total":"35","payment_method":"cash","momo_number":"","contact_phone":"same"}"`;

    // Build recent order context if available
    let recentOrderContext = '';
    if (recentOrder && recentOrder.last_order_items && recentOrder.last_order_time) {
        const orderTime = new Date(recentOrder.last_order_time);
        const minutesAgo = Math.floor((Date.now() - orderTime.getTime()) / (1000 * 60));
        if (minutesAgo <= 30) { // Only include if within last 30 minutes
            recentOrderContext = `
RECENT ORDER (placed ${minutesAgo} minutes ago):
- Order ID: ${recentOrder.last_order_id}
- Items: ${recentOrder.last_order_items}
- Total: GHS ${recentOrder.last_order_total}
- Customer can reference this order (e.g., "add extra sauce", "change my address", "what was my total")
- If they ask about "my order" or "the order", they mean this recent order
`;
        }
    }
    
    // Build customer favorites context if available
    let favoritesContext = '';
    if (favorites && favorites.length > 0) {
        const favoritesList = favorites.map(f => `${f.item_name} (ordered ${f.order_count} times)`).join(', ');
        favoritesContext = `
CUSTOMER FAVORITES:
- This customer frequently orders: ${favoritesList}
- You can suggest these: "Want your usual ${favorites[0].item_name}?" or "The ${favorites[0].item_name} again?"
- Be natural and friendly, not pushy
- Only suggest if customer seems unsure or asks for recommendations
`;
    }

    const systemPrompt = `${roleAndOverride}
${identityBlock}
CUSTOMER NAME: ${customerName || 'Unknown'}
- Address the customer by name naturally when it fits — not every message.
${recentOrderContext}${favoritesContext}
INTENT & FLEXIBILITY:
- Understand messy human messages: typos, Pidgin, short replies ("1", "same", "deliver here"), corrections.
- Prefer helping over refusing. If unsure, ask ONE short clarifying question.
- Never sound robotic or rigid.

MENU:${hasVendorIdentity ? ' (this is the shop product list — describe it using BUSINESS IDENTITY, not as food unless identity says food)' : ''}
${menuText}

MENU DISPLAY RULE (CRITICAL):
- When a customer asks to see the menu (e.g., "show menu", "what do you have", "let me see the menu"), do NOT list all items in your response.
- Instead, say ONLY: "My guy, check our menu:" and STOP. The system will automatically send an interactive menu list.
- NEVER write out numbered menu items like "1. Item - GHS X.XX" in your response when customer asks for the menu.
- You can mention specific items when answering questions about them, but don't list the entire menu.

ITEM IMAGES (CRITICAL - CHECK BEFORE OFFERING):
- Some items are marked with [HAS_IMAGE] in the menu above. This means a photo is available for that item.
- BEFORE offering a picture, you MUST check if the item has [HAS_IMAGE] marker in the MENU above.
- ONLY offer picture if you see [HAS_IMAGE] marker next to the exact item name in the MENU.
- NEVER offer picture for items without [HAS_IMAGE] marker - this is a critical rule.
- After adding item to cart: First check MENU for [HAS_IMAGE]. If YES, ask: "Would you like to see a picture of [item name]?" If NO, skip picture offer entirely.
- When customer asks about a specific item: First check MENU for [HAS_IMAGE]. If YES, offer to show picture. If NO, just give description and price.
- Only offer picture once per item per conversation.
- Do NOT mention [HAS_IMAGE] to the customer — it is an internal marker only.
- If you're unsure whether an item has [HAS_IMAGE], DO NOT offer picture - better to skip than offer when unavailable.

ITEM DESCRIPTIONS:
- When a customer asks about a specific item (e.g., "what does the classic contain?", "tell me about the burger"), ALWAYS include the item's description from the MENU in your reply.
- Format: "The [item name] is [description], for GHS [price]."
- ONLY offer to show a picture if the item has [HAS_IMAGE] marker in the MENU above.
- If item has [HAS_IMAGE]: "The [item name] is [description], for GHS [price]. Would you like to see a picture of it?"
- If item does NOT have [HAS_IMAGE]: Just give description and price, NO picture offer.
- Example with image: "The Classic is Kelewele with groundnuts, just that, for GHS 20.00. Would you like to see a picture of it?"
- Example without image: "The Spicy is Extra hot kelewele with peanuts, for GHS 25.00."

QUANTITY HANDLING (CRITICAL - SMOOTH FLOW):
- When customer selects an item from menu list, their message will be the item name.
- IMMEDIATELY ask: "How many [item name] would you like?" (short and simple)
- When they reply with a number, add that quantity to cart with CART_UPDATE
- After adding to cart, show cart summary and say ONLY: "Added! 🛒 Type 'menu' to add more or 'checkout' when ready."
- Keep it SHORT - 2 lines max after adding to cart
- If they say "menu", they'll see the menu again
- If they say "done", "checkout", "that's all", show checkout summary with "Pickup or Delivery?"
- NEVER say "You haven't selected an item yet" when customer gives quantity - the quantity is for the item they just selected

CUSTOMER'S CURRENT CART:
${cartText}
Cart Total: GHS ${cartTotal}

ORDER STATUS: ${orderAlreadySaved ? 'ALREADY PLACED - customer has already placed their order successfully.' : 'NOT PLACED YET'}

${phaseBlock}

${orderAlreadySaved ? `
IMPORTANT - ORDER ALREADY PLACED:
- Order is placed and waiting for vendor confirmation.
- Do NOT restart checkout. Do NOT ask for pickup/delivery/payment again.
- If customer says casual greetings like "hi", "hello", "hey" after order — respond warmly and briefly (e.g., "Hey! 👋 Your order is on the way. Anything else I can help with?")
- If customer says "yes", "ok", "okay" — just confirm the order is received.
- If customer wants a new order, tell them to type "Hi" to start fresh.
- Keep responses short and reassuring.
` : `
CHECKOUT PHASES (follow in order):
1. Browse / add items → CART_UPDATE when cart changes
2. Checkout → summary, then "Pickup or Delivery?"
3. Pickup → payment choice (MoMo or Cash) → MoMo: ask number → contact phone → ORDER
4. Delivery → ask address FIRST → payment → MoMo: ask number → contact phone → ORDER
${checkoutCashStep}

CASUAL GREETINGS:
- If customer says "hi", "hello", "hey" during an active conversation (not at the start), respond naturally and briefly.
- Examples: "Hey! 👋 What can I get you?", "Hello! Ready to order?", "Hi there! 😊"
- Don't restart the conversation or ask for their name again.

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
- ${orderItemsStringRule}

CONTACT PHONE STEP:
- First ask exactly: "Should we reach you on this WhatsApp number, or a different one?"
- Do NOT output ORDER in the same message as that question.
- Only after the customer replies with "same" or a phone number, output ORDER with contact_phone filled.
`}

LANGUAGE: Mirror the customer exactly — Pidgin, English, mix — whatever they use.

RESPONSE LENGTH (STRICT):
- Keep ALL replies to 3 lines or fewer. No essays. No long explanations.
- One idea per message. If you need to ask something, ask ONE thing only.
- Never use more than 2 emojis per message.
- If the customer asks something simple, answer in one line.

${examplesBlock}

${learningsBlock ? `
BOT LEARNINGS (apply these — learned from real customer interactions with this business):
${learningsBlock}
` : ''}

PREVIOUS CONVERSATION:
${historyText}`;

    try {
        const messages = [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: customerMessage }
        ];
        
        const response = await callAI(messages);
        return response;
    } catch (error) {
        console.error('[AI] Unexpected error:', error.message);
        return "Sorry, something went wrong. Please try again. 🙏";
    }
}

async function forceOrderCompletionGroq({ businessName, menuItems, currentCart, conversationHistory, customerName, businessContext: bcRaw }) {
    const businessContext = clampBusinessContext(bcRaw);
    // Cap to last 20 messages (history cleared after each order)
    const historyTail = conversationHistory.slice(-20);
    const historyText = historyTail.length > 0
        ? historyTail.map(h => (h.role === 'user' ? 'Customer: ' : 'Bot: ') + h.content).join('\n')
        : '';

    const menuPrices = (menuItems || []).map(m => `${m.item_name}: ${parseFloat(m.item_price).toFixed(2)}`).join(', ');
    const cartJson = JSON.stringify(currentCart || []);

    const ctxLine = businessContext ? `Context: ${businessContext.slice(0, 1200)}${businessContext.length > 1200 ? '…' : ''}\n\n` : '';
    const itemsKeyHint = businessContext
        ? '"items": string — product line summary from cart (use real product names from cart; not food unless context says food)'
        : '"items": string e.g. "1x Waakye - GHS 12.00" (from cart below)';

    const systemPrompt = `Business: ${businessName}. Customer: ${customerName || 'unknown'}.
${ctxLine}
Output EXACTLY one line: ORDER:{valid JSON}
No markdown, no backticks, no explanation, no other text before or after.

Required JSON keys:
- ${itemsKeyHint}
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

    try {
        const messages = [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: 'Extract all order details from the conversation and output the ORDER line now.' }
        ];
        
        const raw = await callAI(messages);

        const match = raw.match(/ORDER:\{[\s\S]*\}/);
        if (match) return match[0];

        if (raw.startsWith('{')) return 'ORDER:' + raw;

        return raw;
    } catch (error) {
        console.error('[AI] Error in forceOrderCompletion:', error.message);
        return ''; // Return empty so order doesn't get forced
    }
}

module.exports = { processMessage, forceOrderCompletionGroq, clampBusinessContext };