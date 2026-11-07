/**
 * Chat Helpers
 *
 * Shared by the browsing handler and the checkout-step handler: menu and
 * business lookups, conversation memory, cart changes, and the AI call.
 */

const supabase = require('./supabase');
const { interpretMessage } = require('./ai');
const { setPhase, PHASES, buildCartSummary } = require('./phaseRouter');
const { getActiveOrders, canCustomerCancel, tooLateToCancelText, formatActiveOrders, shortOrderId, openingHoursText } = require('./orderHandler');
const { MAX_QTY, rankItems } = require('./menuMatcher');
const { getProfile } = require('./businessProfile');

// Above this many products the AI gets a shortlist instead of the whole catalogue.
const AI_MENU_LIMIT = 60;
const AI_SHORTLIST = 40;

async function getMenu(businessName) {
    const { data } = await supabase
        .from('menus')
        .select('*')
        .eq('business_name', businessName)
        .eq('available', true);
    return data || [];
}

async function getBusiness(businessName) {
    const { data: byName } = await supabase
        .from('businesses')
        .select('*')
        .eq('name', businessName)
        .maybeSingle();
    if (byName) return byName;
    const { data: byBizName } = await supabase
        .from('businesses')
        .select('*')
        .eq('business_name', businessName)
        .maybeSingle();
    return byBizName;
}

async function getShopSettings(businessName) {
    const { data } = await supabase
        .from('business_settings')
        .select('delivery_fee, open_time, close_time, pay_directly_enabled, pay_online_enabled')
        .eq('business_name', businessName)
        .maybeSingle();
    return data || {};
}

async function getDeliveryFee(businessName) {
    return parseFloat((await getShopSettings(businessName)).delivery_fee) || 0;
}

// ── Conversation memory ──

async function loadHistory(fromNumber, businessName) {
    const { data } = await supabase
        .from('conversation_history')
        .select('role, content, created_at')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .order('created_at', { ascending: false })
        .limit(10);
    return (data || []).reverse();
}

const HISTORY_KEEP_MS = 48 * 60 * 60 * 1000;
const HISTORY_CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
let lastHistoryCleanup = 0;

// Old chat history is only useful for a short while; drop it so the table stays small.
async function cleanupHistory() {
    const now = Date.now();
    if (now - lastHistoryCleanup < HISTORY_CLEANUP_INTERVAL_MS) return;
    lastHistoryCleanup = now;
    const { error } = await supabase
        .from('conversation_history')
        .delete()
        .lt('created_at', new Date(now - HISTORY_KEEP_MS).toISOString());
    if (error) console.warn('[history cleanup]', error.message);
}

async function recordTurn(fromNumber, businessName, userText, botText, startedAt) {
    if (!businessName) return;
    await cleanupHistory().catch(e => console.warn('[history cleanup]', e.message));
    const rows = [];
    if (userText) rows.push({ customer_phone: fromNumber, business_name: businessName, role: 'user', content: String(userText).slice(0, 1000), created_at: startedAt });
    if (botText) rows.push({ customer_phone: fromNumber, business_name: businessName, role: 'assistant', content: String(botText).slice(0, 1000), created_at: new Date().toISOString() });
    if (rows.length === 0) return;
    try {
        const { error } = await supabase.from('conversation_history').insert(rows);
        if (error) console.warn('[history] Insert failed:', error.message);
    } catch (e) {
        console.warn('[history] Insert failed:', e.message);
    }
}

// ── AI ──

async function askAI(session, message, fromNumber) {
    const businessName = session.business_name;
    const [menu, business, settings, history, profile] = await Promise.all([
        getMenu(businessName),
        getBusiness(businessName),
        getShopSettings(businessName),
        loadHistory(fromNumber, businessName),
        getProfile(businessName),
    ]);
    const deliveryFee = parseFloat(settings.delivery_fee) || 0;

    // Big catalogues: send the AI the closest products, the cart items and the sections.
    let menuItems = menu;
    let catalogNote = '';
    if (menu.length > AI_MENU_LIMIT) {
        const inCart = new Set((session.cart || []).map(c => c.item_name));
        // The customer's last few messages help with "add one more of that"
        const recent = history.filter(h => h.role === 'user').slice(-2).map(h => h.content).join(' ');
        const close = rankItems(`${message} ${recent}`, menu, AI_SHORTLIST);
        menuItems = [...new Map([...menu.filter(m => inCart.has(m.item_name)), ...close].map(m => [m.item_name, m])).values()];
        const sections = [...new Set(menu.map(m => String(m.category || '').trim()).filter(Boolean))];
        catalogNote = `(The shop has ${menu.length} products; only the closest matches are listed above. ` +
            `Sections: ${sections.join(', ') || 'none'}. If what they want is not listed, use "answer": ` +
            'say you could not find it and ask them to type the product name or type *menu*.)';
    }

    return interpretMessage({
        message,
        businessName,
        businessKind: profile.aiDescription,
        catalogNote,
        menuItems,
        cart: session.cart || [],
        phase: session.phase,
        history,
        customerName: session.customer_first_name || session.customer_name || null,
        deliveryFee,
        openingHours: openingHoursText(settings),
        // Same rules as the payment buttons at checkout
        paymentOptions: [
            settings.pay_online_enabled !== false && 'Mobile Money (MoMo)',
            (settings.pay_directly_enabled !== false || settings.pay_online_enabled === false) && 'cash on delivery or pickup',
        ].filter(Boolean).join(' or ') + ' only (no cards or bank transfer)',
        lastOrderItems: session.last_order_items || null,
        business: {
            businessContext: business?.business_context || '',
            botName: business?.bot_name || null,
            botPersona: business?.bot_persona || null,
            botSpecialInstructions: business?.bot_special_instructions || null,
            location: business?.bot_location || null,
            deliveryZones: business?.delivery_zones || null,
            boundaries: business?.bot_boundaries || null,
        },
    });
}

/**
 * Answer a question asked in the middle of a checkout step, then repeat the
 * step's question so the customer knows what to do next.
 */
async function answerThenReprompt(session, message, fromNumber, reprompt, buttons = null) {
    let answer = null;
    if (/\bdeliver/i.test(message) && /\b(how much|cost|charge|fee|price)\b/i.test(message)) {
        answer = await deliveryFeeText(session.business_name, message, session.cart);
    } else {
        const intent = await askAI(session, message, fromNumber);
        if (intent?.action === 'answer' && intent.reply) answer = intent.reply;
    }
    return { reply: answer ? `${answer}\n\n${reprompt}` : reprompt, buttons, session };
}

async function deliveryFeeText(businessName, message = '', cart = []) {
    const fee = await getDeliveryFee(businessName);
    const area = /\b(to|in|at|around)\s+\w/i.test(message) ? ' The vendor will confirm they cover your area.' : '';
    // "How much with delivery?" with items in the cart: give the full total too
    const items = cartTotal(cart);
    const total = items > 0 && fee > 0
        ? ` Your cart is GHS ${items.toFixed(2)}, so the total with delivery is *GHS ${(items + fee).toFixed(2)}*.`
        : '';
    return fee > 0
        ? `Delivery costs GHS ${fee.toFixed(2)}.${total}${area}`
        : `The vendor will confirm the delivery fee for your area.`;
}

// ── Cart ──

function cartTotal(cart) {
    return (cart || []).reduce((s, i) => s + i.item_price * i.quantity, 0);
}

/**
 * Add [{ item, qty }] to the cart and ask about special instructions.
 */
function addItemsToCart(session, additions, prefix = '') {
    session.cart = session.cart || [];
    const lines = [];
    // Merge repeats ("jollof ... jollof") into one line
    const merged = [];
    for (const a of additions) {
        const same = merged.find(m => m.item.item_name === a.item.item_name);
        if (same) same.qty = (parseInt(same.qty, 10) || 1) + (parseInt(a.qty, 10) || 1);
        else merged.push({ ...a });
    }
    for (const { item, qty } of merged) {
        const q = Math.min(Math.max(parseInt(qty, 10) || 1, 1), MAX_QTY);
        const existing = session.cart.find(c => c.item_name === item.item_name);
        if (existing) existing.quantity = Math.min(existing.quantity + q, MAX_QTY);
        else session.cart.push({ item_name: item.item_name, item_price: parseFloat(item.item_price), quantity: q });
        lines.push(`${q}x ${item.item_name}`);
    }
    // Remember what was just added so a note can be attached to it.
    session.pending_item = { note_for: additions.map(a => a.item.item_name).join(', ') };
    setPhase(session, PHASES.BROWSING);

    const added = lines.length === 1 ? `Got it! ${lines[0]} added.` : `Got it! Added:\n${lines.join('\n')}`;
    return {
        // Show the whole cart, so items left from earlier are not a surprise in the total.
        reply: `${prefix}${added}\n\n🛒 *Your cart*\n${buildCartSummary(session.cart)}\n\nAny special instructions?`,
        buttons: [
            { id: 'no_special_instructions', title: 'No thanks' },
            { id: 'add_special_instructions', title: 'Add note' }
        ],
        session
    };
}

/**
 * Notes build up across items ("Jollof Rice: no pepper; Kelewele: extra spicy")
 * instead of each one replacing the last.
 */
function appendNote(session, text) {
    const note = String(text || '').trim().slice(0, 300);
    if (!note) return;
    const label = session.pending_item?.note_for;
    const entry = label ? `${label}: ${note}` : note;
    session.special_instructions = session.special_instructions ? `${session.special_instructions}; ${entry}` : entry;
    session.pending_item = null;
}

function cartUpdatedReply(session, prefix = 'Updated 🛒') {
    if (!session.cart || session.cart.length === 0) {
        return { reply: `${prefix}\n\nYour cart is now empty. Type *menu* to see what we have.`, buttons: null, session };
    }
    return { reply: `${prefix}\n\n${buildCartSummary(session.cart)}\n\nType *checkout* when you're ready.`, buttons: null, session };
}

// ── Cancel / status ──

// "Cancel" can mean the cart, a placed order, or both. Orders can be cancelled
// until the vendor starts preparing them; after that the customer gets the vendor's contact.
async function cancelPrompt(session, fromNumber) {
    const hasCart = !!(session.cart && session.cart.length > 0);
    const cartText = hasCart ? buildCartSummary(session.cart) : '';
    const orders = await getActiveOrders(fromNumber, session.business_name);
    const cancellable = orders.find(canCustomerCancel);

    if (cancellable) {
        const orderText = `*Order #${shortOrderId(cancellable)}*\n${cancellable.items}\nTotal: GHS ${(parseFloat(cancellable.total_amount) || 0).toFixed(2)}`;
        if (hasCart) {
            return {
                reply: `What would you like to cancel?\n\n${orderText}\n\n*Your cart*\n${cartText}`,
                buttons: [
                    { id: `cancel_order_${cancellable.id}`, title: 'Cancel order' },
                    { id: 'cancel_order', title: 'Clear cart' },
                    { id: 'keep_cart', title: 'Keep both' }
                ],
                session
            };
        }
        return {
            reply: `Cancel this order?\n\n${orderText}`,
            buttons: [
                { id: `cancel_order_${cancellable.id}`, title: 'Cancel order' },
                { id: 'keep_order', title: 'Keep my order' }
            ],
            session
        };
    }

    if (orders.length > 0) {
        const tooLate = await tooLateToCancelText(orders[0], session.business_name);
        if (hasCart) {
            return {
                reply: `${tooLate}\n\nYou also have items in your cart:\n${cartText}\n\nDo you want to clear your cart?`,
                buttons: [
                    { id: 'cancel_order', title: 'Clear cart' },
                    { id: 'keep_cart', title: 'Keep cart' }
                ],
                session
            };
        }
        return { reply: tooLate, buttons: null, session };
    }

    if (hasCart) {
        return {
            reply: `Do you want to cancel and clear your cart?\n\n${cartText}`,
            buttons: [
                { id: 'cancel_order', title: 'Yes, cancel' },
                { id: 'keep_cart', title: 'No, keep it' }
            ],
            session
        };
    }
    return { reply: "There's nothing to cancel right now. Type *menu* to start an order.", buttons: null, session };
}

async function statusReply(session, fromNumber) {
    const text = formatActiveOrders(await getActiveOrders(fromNumber, session.business_name));
    return {
        reply: text || "You have no active orders right now. Type *menu* to order!",
        buttons: null,
        session
    };
}

module.exports = {
    getMenu,
    getBusiness,
    getDeliveryFee,
    loadHistory,
    recordTurn,
    askAI,
    answerThenReprompt,
    deliveryFeeText,
    cartTotal,
    addItemsToCart,
    appendNote,
    cartUpdatedReply,
    cancelPrompt,
    statusReply,
};
