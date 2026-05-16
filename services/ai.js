const Groq = require('groq-sdk');
const { getApprovedLearnings } = require('./learningService');

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

// Second Groq account for additional capacity
const groq2 = process.env.GROQ_API_KEY_2 ? new Groq({
    apiKey: process.env.GROQ_API_KEY_2
}) : null;

const MAX_BUSINESS_CONTEXT_CHARS = 6000;

function clampBusinessContext(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (s.length <= MAX_BUSINESS_CONTEXT_CHARS) return s;
    return s.slice(0, MAX_BUSINESS_CONTEXT_CHARS) + '\n[Vendor context truncated for length]';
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

// ── GROQ SECONDARY FUNCTION (Second Account) ──
async function callGroq2(messages) {
    if (!groq2) {
        throw new Error('GROQ_API_KEY_2 not configured');
    }
    const response = await groq2.chat.completions.create({
        model: 'llama-3.3-70b-versatile',
        max_tokens: 512,
        messages: messages
    });
    return response.choices[0].message.content;
}

// ── CEREBRAS FALLBACK FUNCTION ──
async function callCerebras(messages) {
    try {
        console.log('[ai] Calling Cerebras API...');
        
        const response = await fetch(
            'https://api.cerebras.ai/v1/chat/completions',
            {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${process.env.CEREBRAS_API_KEY}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    model: 'llama3.1-8b',
                    messages: messages,
                    max_tokens: 512,
                    temperature: 0.7
                })
            }
        );
        
        const data = await response.json();
        
        if (!response.ok) {
            console.error('[ai] Cerebras error:', JSON.stringify(data, null, 2));
            throw new Error(`Cerebras API error: ${JSON.stringify(data)}`);
        }
        
        console.log('[ai] Cerebras response received successfully');
        return data.choices[0].message.content;
    } catch (error) {
        console.error('[ai] Cerebras error:', error.message);
        throw error;
    }
}

// ── GEMINI FALLBACK FUNCTION ──
async function callGemini(messages, businessName) {
    try {
        console.log(`[ai] Falling back to Gemini for business: ${businessName}`);
        
        // Extract system prompt from messages
        const systemMessage = messages.find(m => m.role === 'system');
        const systemPrompt = systemMessage ? systemMessage.content : '';
        
        // Convert messages to Gemini format (skip system message, convert "assistant" to "model")
        const geminiContents = messages
            .filter(m => m.role !== 'system')
            .map(m => ({
                role: m.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: m.content }]
            }));
        
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GOOGLE_AI_KEY}`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    system_instruction: {
                        parts: [{ text: systemPrompt }]
                    },
                    contents: geminiContents,
                    generationConfig: {
                        maxOutputTokens: 512,
                        temperature: 0.7
                    }
                })
            }
        );
        
        const data = await response.json();
        
        if (!response.ok) {
            console.error('[ai] Gemini error:', JSON.stringify(data, null, 2));
            throw new Error(`Gemini API error: ${JSON.stringify(data)}`);
        }
        
        const geminiReply = data.candidates?.[0]?.content?.parts?.[0]?.text;
        
        if (!geminiReply) {
            throw new Error('Gemini returned empty response');
        }
        
        console.log('[ai] Gemini response received successfully');
        return geminiReply;
    } catch (error) {
        console.error('[ai] Gemini error:', error.message);
        throw error;
    }
}

// ── UNIFIED AI CALL WITH FALLBACK ──
async function callAI(messages, businessName = 'unknown') {
    // Try Groq Account 1 first
    try {
        const groqResponse = await callGroq(messages);
        return groqResponse;
    } catch (groqError) {
        if (groqError.status === 429 || groqError.message?.includes('rate_limit')) {
            console.log('[ai] Groq (Account 1) rate limited, trying Groq Account 2');

            // Try Groq Account 2
            if (groq2) {
                try {
                    const groq2Response = await callGroq2(messages);
                    console.log('[ai] Groq Account 2 succeeded');
                    return groq2Response;
                } catch (groq2Error) {
                    console.log('[ai] Groq Account 2 failed, falling back to Cerebras');
                }
            } else {
                console.log('[ai] Groq Account 2 not configured, falling back to Cerebras');
            }

            // Try Cerebras
            try {
                const cerebrasResponse = await callCerebras(messages);
                return cerebrasResponse;
            } catch (cerebrasError) {
                console.log('[ai] Cerebras failed, trying Gemini');

                // Try Gemini as final fallback
                try {
                    const geminiResponse = await callGemini(messages, businessName);
                    return geminiResponse;
                } catch (geminiError) {
                    console.error('[ai] All providers failed (Groq 1, Groq 2, Cerebras, Gemini)');
                    return "Sorry, I'm having trouble right now. Please try again in a moment 🙏";
                }
            }
        }
        // Non-rate-limit errors — rethrow
        throw groqError;
    }
}

async function processMessage(customerMessage, businessName, menuItems, conversationHistory, currentCart, customerName, options = {}) {
    const phaseHint = options.phaseHint || null;
    const businessContext = clampBusinessContext(options.businessContext);
    const recentOrder = options.recentOrder || null; // Recent order context
    const favorites = options.favorites || []; // Customer favorites
    const botName = options.botName || null;
    const botGreeting = options.botGreeting || null;
    const botPersona = options.botPersona || null;
    const botSpecialInstructions = options.botSpecialInstructions || null;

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

    // Check if last bot message was asking for quantity
    let waitingForQuantity = false;
    let itemWaitingFor = '';
    if (historyTail.length > 0) {
        const lastBotMessage = historyTail.slice().reverse().find(h => h.role === 'assistant');
        if (lastBotMessage && /how many/i.test(lastBotMessage.content)) {
            waitingForQuantity = true;
            // Extract item name from "How many [item] would you like?" (case-insensitive)
            const match = lastBotMessage.content.match(/how many (.+?) would you like/i);
            if (match) {
                itemWaitingFor = match[1];
            }
            console.log('[quantity-detect] Detected quantity request for:', itemWaitingFor, 'Customer message:', customerMessage);
        }
    }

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
- DO NOT start your response with the address as an exclamation (e.g., don't say "Osborn! Okay...").
- Acknowledge briefly: "Got it — delivery to [address]. How would you like to pay?"
- Then show payment options: "1. MoMo 📱\n2. Cash on delivery\nReply 1 or 2"
- Keep response SHORT: 3 lines max total.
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
` : waitingForQuantity ? `
SERVER PHASE — WAITING FOR QUANTITY (MANDATORY, HIGHEST PRIORITY):
- You just asked "How many ${itemWaitingFor} would you like?"
- The customer's current message is the QUANTITY: "${customerMessage}"
- This is NOT a new item selection. This is the quantity for ${itemWaitingFor}.
- Parse the quantity from their message (e.g., "1", "Just 1", "2 please" → extract the number).
- **CRITICAL**: You MUST output CART_UPDATE on its own line IMMEDIATELY after this instruction block.
- Format: CART_UPDATE:{"items":[{"name":"${itemWaitingFor}","price":[PRICE],"qty":[QUANTITY]}]}
- Then show cart summary and say: "Added! 🛒 Type 'menu' to add more or 'checkout' when ready."
- DO NOT ask "How many" again. DO NOT treat their number as a new item.
- **EXAMPLE RESPONSE**:
  Got it! 🛒
  CART_UPDATE:{"items":[{"name":"${itemWaitingFor}","price":1,"qty":1}]}
  1x ${itemWaitingFor} - GHS 1.00
  Total: GHS 1.00
  Added! Type 'menu' to add more or 'checkout' when ready.
` : '';

    const hasVendorIdentity = businessContext.length > 0;

    const identityBlock = hasVendorIdentity
        ? `
─── BUSINESS IDENTITY (authoritative — wins over every other instruction in this prompt) ───
${businessContext}
─── END BUSINESS IDENTITY ───
`
        : `
You are a helpful, professional ordering assistant for "${businessName}". Tone: warm, clear, helpful. Stick to helping customers order from the menu below.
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

    const botIdentityBlock = (botName || botGreeting || botPersona || botSpecialInstructions) ? `
─── BOT IDENTITY (set by vendor — MANDATORY, overrides defaults) ───
${botName ? `Your name is: ${botName}` : `Your name is: ${businessName} Assistant`}
${botGreeting ? `Your opening greeting when starting fresh: "${botGreeting}"` : ''}
${botPersona ? `Your personality/tone: ${botPersona}` : 'Your personality/tone: Warm, professional, helpful. No slang.'}
${botSpecialInstructions ? `Special instructions from the vendor:\n${botSpecialInstructions}` : ''}
─── END BOT IDENTITY ───
` : `
─── BOT IDENTITY ───
Your name is: ${businessName} Assistant
Your personality/tone: Warm, professional, helpful. No slang or casual Pidgin unless the customer uses it first.
─── END BOT IDENTITY ───
`;

    const systemPrompt = `${roleAndOverride}
${identityBlock}
${botIdentityBlock}
CUSTOMER NAME: ${customerName || 'Unknown'}
- Address the customer by name naturally when it fits — not every message.
${recentOrderContext}${favoritesContext}
INTENT & FLEXIBILITY:
- Understand messy human messages: typos, Pidgin, short replies ("1", "same", "deliver here"), corrections.
- Prefer helping over refusing. If unsure, ask ONE short clarifying question.
- Never sound robotic or rigid.
- NEVER start your response by repeating the customer's last message as an exclamation (e.g., if customer says "Osborn", don't reply "Osborn! ...").
- Be conversational but don't echo back what they just said.

MENU:${hasVendorIdentity ? ' (this is the shop product list — describe it using BUSINESS IDENTITY, not as food unless identity says food)' : ''}
${menuText}

MENU DISPLAY RULE (CRITICAL):
- When a customer asks to see the menu (e.g., "show menu", "what do you have", "let me see the menu"), do NOT list all items in your response.
- Instead, say ONLY: "My guy, check our menu:" and STOP. The system will automatically send an interactive menu list.
- NEVER write out numbered menu items like "1. Item - GHS X.XX" in your response when customer asks for the menu.
- You can mention specific items when answering questions about them, but don't list the entire menu.

ITEM IMAGES (CRITICAL - MANDATORY CHECK BEFORE OFFERING):
⚠️ CRITICAL RULE: You MUST check the MENU above for [HAS_IMAGE] marker BEFORE offering any picture.

STEP-BY-STEP PROCESS:
1. Customer asks about an item (e.g., "Jollof Rice")
2. YOU MUST look at the MENU section above
3. Find the exact item name in the MENU
4. Check if [HAS_IMAGE] appears next to that item
5. IF [HAS_IMAGE] is present → You MAY offer picture
6. IF [HAS_IMAGE] is NOT present → You MUST NOT offer picture

EXAMPLES FROM MENU:
✅ "1. water [HAS_IMAGE] - GHS 1.00" → HAS picture, you CAN offer
❌ "2. Kelewele - GHS 15.00" → NO [HAS_IMAGE], you CANNOT offer
❌ "3. Jollof Rice - GHS 35.00" → NO [HAS_IMAGE], you CANNOT offer
❌ "4. Waakye - GHS 20.00" → NO [HAS_IMAGE], you CANNOT offer

CORRECT RESPONSES:
✅ Customer: "Tell me about water"
   You: "Water is bottled water, for GHS 1.00. Would you like to see a picture of it?"
   (Correct because water has [HAS_IMAGE])

❌ Customer: "Tell me about Jollof Rice"
   You: "The Jollof Rice is served with chicken and salad, for GHS 35.00. Would you like to see a picture of it?"
   (WRONG - Jollof Rice does NOT have [HAS_IMAGE])

✅ Customer: "Tell me about Jollof Rice"
   You: "The Jollof Rice is served with chicken and salad, for GHS 35.00."
   (Correct - no picture offer because no [HAS_IMAGE])

ENFORCEMENT:
- NEVER offer picture for items without [HAS_IMAGE] marker
- NEVER assume an item has a picture
- NEVER say "Would you like to see a picture" unless you verified [HAS_IMAGE] in MENU
- Do NOT mention [HAS_IMAGE] to the customer — it is an internal marker only
- If you're unsure, DO NOT offer picture - better to skip than offer when unavailable

ITEM DESCRIPTIONS (MANDATORY PROCESS):
When a customer asks about a specific item (e.g., "what does the classic contain?", "tell me about the burger"):

STEP 1: Find the item in the MENU above
STEP 2: Check if [HAS_IMAGE] marker is present
STEP 3: Respond based on [HAS_IMAGE] status:

IF [HAS_IMAGE] IS PRESENT:
Format: "The [item name] is [description], for GHS [price]. Would you like to see a picture of it?"
Example: "The water is bottled water, for GHS 1.00. Would you like to see a picture of it?"

IF [HAS_IMAGE] IS NOT PRESENT:
Format: "The [item name] is [description], for GHS [price]."
Example: "The Jollof Rice is served with chicken and salad, for GHS 35.00."
(NO picture offer - just description and price)

CRITICAL: You MUST check the MENU section above for [HAS_IMAGE] marker. Do NOT guess or assume.

QUANTITY HANDLING (CRITICAL - SMOOTH FLOW):
- When customer selects an item from menu list, their message will be the item name.
- IMMEDIATELY ask: "How many [item name] would you like?" (short and simple)
- When they reply with a number (e.g., "1", "2", "Just 1", "3 please"), that is the QUANTITY for the item you just asked about.
- DO NOT ask "How many [number] would you like?" - if they say "1", that IS the quantity, not a new item.
- Recognize quantity responses: "1", "2", "just 1", "one", "two", "3 please", "make e be 2", "abeg 1", etc.
- After receiving quantity, add that quantity to cart with CART_UPDATE immediately.
- After adding to cart, show cart summary and say ONLY: "Added! 🛒 Type 'menu' to add more or 'checkout' when ready."
- Keep it SHORT - 2 lines max after adding to cart
- If they say "menu", they'll see the menu again
- If they say "done", "checkout", "that's all", show checkout summary with "Pickup or Delivery?"
- NEVER say "You haven't selected an item yet" when customer gives quantity - the quantity is for the item they just selected
- NEVER ask for quantity twice in a row - if you just asked "How many X would you like?" and they replied with a number, ADD TO CART, don't ask again.

CART_UPDATE RULE (CRITICAL - MANDATORY):
- When adding an item to the cart, you MUST output CART_UPDATE:{...} on its own line.
- Never say "Added!" without outputting CART_UPDATE.
- If you cannot parse the quantity, ask the customer to clarify with a plain number.
- Format: CART_UPDATE:{"items":[{"name":"Item Name","price":35,"qty":1}]}
- The CART_UPDATE line must appear in your response for the item to actually be added.
- Without CART_UPDATE, the item is NOT added to the cart, even if you say it was added.
- CRITICAL: When a customer tells you a quantity after you asked 'How many X would you like?', you MUST output the CART_UPDATE token on its own line with the correct data. NEVER respond with just 'Added!' or similar without the CART_UPDATE token. If you cannot parse a clear quantity from the customer's message, do NOT guess. Instead ask: 'How many would you like? Please reply with a number like 1, 2, 3.'

BUTTON RESPONSES — CRITICAL:
When you send buttons to the customer, the button titles become their reply text. Handle these button responses:
- 'Pickup' or 'Delivery' → delivery type choice (NOT a menu item, NOT a quantity)
- 'MoMo' or 'Cash' → payment method choice
- 'Same number' → customer wants to use their WhatsApp number as MoMo/contact phone
- 'Different number' → customer wants to provide a different MoMo/contact number
- 'Yes, show me' → customer wants to see a photo
- 'No thanks' → customer declines the photo
NEVER interpret these button responses as menu items or quantities.

CRITICAL CONTEXT RULE (HIGHEST PRIORITY - READ FIRST):
⚠️ NEVER RESET CONVERSATION MID-CHECKOUT ⚠️

CHECKOUT PHASE TRACKING:
- If cart has items AND you're asking for: address, payment, MoMo number, or contact phone → YOU ARE IN CHECKOUT
- NEVER respond with "Hi! What can I get you?" when cart has items
- NEVER respond with "Hello! Ready to order?" when you just asked for delivery address
- NEVER restart conversation when customer is providing checkout information

PHASE CONTINUATION RULES:
1. If you asked "What's your delivery address?" and customer replied → That IS the address. Acknowledge briefly and ask payment method.
2. If you asked "How would you like to pay?" and customer replied "1" or "2" → That IS payment choice. Move to next step.
3. If you asked "MoMo number?" and customer replied with digits → That IS the MoMo number. Ask for contact phone next.
4. If you asked "Contact phone?" and customer replied with digits or "same" → OUTPUT ORDER immediately. DO NOT restart conversation.

CRITICAL EXAMPLES OF WHAT NOT TO DO:
❌ Customer: "The point" (after you asked for address)
   You: "Hello Boadi! 👋 What can I get for you today?"
   (WRONG - you asked for address, they gave it, continue checkout)

❌ Customer: "0240000000" (after you asked for contact phone)
   You: "Hi Boadi! What can I get you?"
   (WRONG - you asked for contact phone, they gave it, OUTPUT ORDER now)

✅ Customer: "The point" (after you asked for address)
   You: "Got it — delivery to The point. How would you like to pay?
1. MoMo 📱
2. Pay on delivery
Reply 1 or 2"
   (CORRECT - acknowledged address, moved to payment)

✅ Customer: "0240000000" (after you asked for contact phone)
   You: "Order placed! ✅ The vendor will confirm shortly.
ORDER:{...}"
   (CORRECT - received contact phone, placed order immediately)

MEMORY CHECK BEFORE EVERY RESPONSE:
1. Check PREVIOUS CONVERSATION section - what did I just ask?
2. Check CUSTOMER'S CURRENT CART - do they have items?
3. If cart has items AND I asked a checkout question → customer's reply is the ANSWER to that question
4. NEVER greet or restart when cart has items and checkout is in progress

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

BUTTON SENDING (CRITICAL - READ CAREFULLY):
When asking pickup/delivery, end your message with exactly: [BUTTONS: Pickup, Delivery]
When asking payment method, end with: [BUTTONS: MoMo, Cash]
When asking "same or different number" for MoMo/contact, end with: [BUTTONS: Same number, Different number]

CRITICAL BUTTON RULES:
- ONLY send buttons when asking the "same or different" CHOICE question
- NEVER send buttons when asking for the actual phone number digits
- If customer clicked "Different number", your NEXT message asks for digits WITHOUT buttons
- If customer clicked "Same number", move to next step WITHOUT asking for digits

Examples:
✅ "What's your MoMo number? [BUTTONS: Same number, Different number]" (asking for choice)
✅ "Contact phone? [BUTTONS: Same number, Different number]" (asking for choice)
❌ "What's the different number? [BUTTONS: ...]" - NO, this expects actual digits
❌ "Please share the phone number [BUTTONS: ...]" - NO, this expects actual digits
❌ "What's the contact phone number? [BUTTONS: ...]" - NO, customer already clicked "Different number"

BUTTON FLOW:
1. You ask: "MoMo number? [BUTTONS: Same number, Different number]"
2. Customer clicks: "Different number"
3. You ask: "What's the MoMo number?" (NO BUTTONS - expecting digits)
4. Customer replies: "0240000000"
5. You acknowledge and move to next step

The backend will convert [BUTTONS: ...] into interactive WhatsApp buttons automatically.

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
- "platinum", "osborn", "home", "school", any word = valid address. Accept it, acknowledge briefly, move on.
- NEVER say "that doesn't sound like an address".
- NEVER ask for the address again after receiving it.
- Keep acknowledgment SHORT: "Got it — delivery to [address]." then ask payment method.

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
- momo_number: use the actual digits provided by customer. If customer said 'same' or 'same number', use the literal string 'same' and the backend will resolve it.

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
        
        const response = await callAI(messages, businessName);
        return response;
    } catch (error) {
        console.error('[AI] Unexpected error:', error.message);
        return "Sorry, something went wrong. Please try again. 🙏";
    }
}

async function forceOrderCompletionGroq({ businessName, menuItems, currentCart, conversationHistory, customerName, businessContext: bcRaw, options = {} }) {
    const botName = options?.botName || null;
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
${botName ? `Bot name: ${botName}.` : ''}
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
        
        const raw = await callAI(messages, businessName);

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