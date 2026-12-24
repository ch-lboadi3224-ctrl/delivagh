// Decides who answers an incoming WhatsApp message:
//   1. which business (its own WhatsApp number, else the customer's current shop)
//   2. the owner (owner mode) or a customer
//   3. a person (the owner took the chat over) or the bot
//   4. which engine: the Claude agent (ai_engine = 'agent') or the legacy flow
// Agent chats are logged in conversations/messages for the dashboard.
// If the agent fails for any reason, the legacy engine answers instead.
const supabase = require('./supabase');
const { getBotReply } = require('../controllers/getBotReply');
const engine = require('./conversationEngine');
const { isConfigured } = require('./agent/claude');
const { replyAsAgent } = require('./agent/agent');
const { replyAsOwnerAssistant, ownerWritesToCustomer } = require('./agent/owner');
const { getConversation, logMessage } = require('./agent/conversations');
const { alertOwner } = require('./ownerAlerts');
const { localPhone } = require('./agent/tools');

// Payment steps run on the legacy engine for every shop (Kora prompt, OTP).
const LEGACY_PHASES = new Set(['awaiting_momo_confirm', 'awaiting_momo_otp', 'registration_name', 'registration_email']);

function phoneVariants(fromNumber) {
    const d = String(fromNumber || '').replace(/\D/g, '');
    const rest = d.startsWith('233') ? d.slice(3) : d.replace(/^0/, '');
    return ['0' + rest, '233' + rest, '+233' + rest, 'whatsapp:+233' + rest];
}

async function getBusinessByName(name) {
    if (!name) return null;
    const { data } = await supabase.from('businesses').select('*').eq('name', name).maybeSingle();
    return data || null;
}

async function getSettings(name) {
    const { data } = await supabase.from('business_settings').select('*').eq('business_name', name).maybeSingle();
    return data || {};
}

// A business with its own WhatsApp number (not the shared Delivagh number).
async function businessForNumber(phoneNumberId) {
    if (!phoneNumberId || phoneNumberId === process.env.META_PHONE_NUMBER_ID) return null;
    const { data } = await supabase.from('businesses').select('*').eq('whatsapp_phone_number_id', String(phoneNumberId)).maybeSingle();
    return data || null;
}

async function ownedAgentBusinesses(fromNumber) {
    const { data, error } = await supabase.from('businesses').select('*')
        .in('owner_phone', phoneVariants(fromNumber)).eq('ai_engine', 'agent');
    if (error) return [];
    return data || [];
}

async function noteOwnerSeen(owned) {
    const { error } = await supabase.from('businesses').update({ owner_last_seen_at: new Date().toISOString() }).in('id', owned.map(b => b.id));
    if (error) console.error('[router] could not note the owner message:', error.message);
}

// The Kora webhook marks an order paid but leaves the chat waiting for an OTP or
// a "send prompt" answer. Once the order is paid, the customer can talk normally.
async function leavePaidMomoPhase(session) {
    if (!['awaiting_momo_confirm', 'awaiting_momo_otp'].includes(session.phase) || !session.pending_order_id) return;
    const { data: order } = await supabase.from('orders').select('payment_status').eq('id', session.pending_order_id).maybeSingle();
    if (order?.payment_status !== 'paid') return;
    session.phase = 'idle';
    await supabase.from('customer_sessions').update({ phase: 'idle' }).eq('customer_phone', session.customer_phone);
}

const legacy = async (text, fromNumber, meta) => ({ reply: await getBotReply(text, fromNumber, meta), after: [] });

/**
 * Returns { reply, after }: the text to send, and actions to run after it is sent.
 */
async function routeInbound({ fromNumber, text, meta = {} }) {
    const isButton = typeof text === 'string' && text.startsWith('ai_btn_');
    const isFlow = meta.type === 'flow_register' || meta.flowRegister;
    if (isFlow) return legacy(text, fromNumber, meta);

    let dedicated = null;
    try { dedicated = await businessForNumber(meta.phoneNumberId); } catch { dedicated = null; }

    // Owner mode
    if (!isButton && isConfigured()) {
        const owned = await ownedAgentBusinesses(fromNumber).catch(() => []);
        const business = dedicated ? owned.find(b => b.id === dedicated.id) : owned[0];
        if (business) {
            // Writing to the Delivagh number opens WhatsApp's 24 hours for alerts.
            if (!dedicated) await noteOwnerSeen(owned);
            try {
                const shops = dedicated ? [business] : owned;
                const direct = await ownerWritesToCustomer({ shops, text, type: meta.type, quotedId: meta.quotedId });
                if (direct) return { ...direct, after: [] };
                return { reply: await replyAsOwnerAssistant({ business, text }), after: [] };
            } catch (e) {
                console.error('[router] owner assistant failed:', e.message);
                return { reply: 'Sorry, the assistant is unavailable right now. Please try again shortly.', after: [] };
            }
        }
    }

    let session = await engine.loadSession(fromNumber);
    let business = dedicated;
    if (dedicated && (!session || session.business_name !== dedicated.name)) {
        // A shop's own number: the customer is always talking to that shop.
        session = { customer_phone: fromNumber, business_name: dedicated.name, phase: 'browsing', cart: [] };
        await engine.saveSession(session);
    }
    if (!business && session) business = await getBusinessByName(session.business_name);
    if (session) await leavePaidMomoPhase(session);

    const useAgent = business && business.ai_engine === 'agent' && isConfigured()
        && !isButton && !LEGACY_PHASES.has(session?.phase);

    if (!useAgent) {
        const res = await legacy(text, fromNumber, meta);
        // The customer just picked an agent shop from the list: the agent greets them.
        if (res.reply === engine.AGENT_START) {
            const fresh = await engine.loadSession(fromNumber);
            const biz = fresh && await getBusinessByName(fresh.business_name);
            if (biz && isConfigured()) return answerWithAgent({ business: biz, session: fresh, fromNumber, text: 'Hi', logText: '[chose this shop]', meta });
            return { reply: fresh ? `Welcome to *${fresh.business_name}*! What would you like today?` : '', after: [] };
        }
        return res;
    }
    return answerWithAgent({ business, session, fromNumber, text, meta });
}

async function answerWithAgent({ business, session, fromNumber, text, logText, meta }) {
    const conversation = await getConversation(business.name, fromNumber, session?.customer_name || null);
    await logMessage(conversation, { direction: 'in', sender: 'customer', body: logText || text, meta: meta.type && meta.type !== 'text' ? { type: meta.type } : null });

    // With the owner: pass the message on, the bot stays quiet. If the owner has not
    // replied for an hour the bot helps again (bot_resumed_at, see reminders.js).
    if (conversation.status === 'human' && !conversation.bot_resumed_at) {
        if (business.owner_phone) {
            const who = conversation.customer_name || session?.customer_name;
            await alertOwner(business, `💬 ${who ? who + ' (' + localPhone(fromNumber) + ')' : localPhone(fromNumber)}: ${text}\n\n_Swipe on this message to reply._`, null, { customer_phone: fromNumber });
        }
        return { reply: '', after: [] };
    }

    try {
        const settings = await getSettings(business.name);
        const result = await replyAsAgent({ business, settings, session: session || { customer_phone: fromNumber, business_name: business.name, cart: [] }, conversation, customerPhone: fromNumber, text });
        if (result.switchBusiness) {
            await engine.resetSession(fromNumber);
            const pick = await engine.handleBusinessSelection(fromNumber);
            return { reply: pick || '', after: [] };
        }
        await logMessage(conversation, { direction: 'out', sender: 'bot', body: result.reply });
        return { reply: result.reply, after: result.after };
    } catch (e) {
        console.error('[router] agent failed, using the legacy engine:', e.message);
        await logMessage(conversation, { direction: 'out', sender: 'system', body: 'Agent error, legacy engine answered: ' + e.message });
        return legacy(text, fromNumber, meta);
    }
}

module.exports = { routeInbound, phoneVariants };
