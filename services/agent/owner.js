// Owner mode: when the shop owner messages the WhatsApp number from their own
// phone, they talk to a back-office assistant instead of the shop bot: sales
// summaries, expenses, and replying to customers during a takeover.
const supabase = require('../supabase');
const { MODEL, createMessage, isConfigured } = require('./claude');
const { sendWhatsApp } = require('../whatsappSend');
const { findAlert } = require('../ownerAlerts');
const { getConversation, logMessage, setStatus, ownerAnswers } = require('./conversations');
const { money, localPhone } = require('./tools');

const strict = schema => ({ type: 'object', additionalProperties: false, ...schema });
const OWNER_TOOLS = [
    {
        name: 'sales_summary',
        description: 'Sales, expenses and profit for a period, from paid or delivered orders and logged expenses.',
        input_schema: strict({ properties: { period: { type: 'string', enum: ['today', 'yesterday', 'this_week', 'this_month'] } }, required: ['period'] }),
    },
    {
        name: 'log_expense',
        description: 'Record money the business spent (stock, gas, transport, salary, rent...).',
        input_schema: strict({
            properties: {
                amount_ghs: { type: 'number', exclusiveMinimum: 0 },
                category: { type: 'string', description: 'One or two words, e.g. stock, gas, transport.' },
                description: { type: 'string' },
            },
            required: ['amount_ghs', 'category', 'description'],
        }),
    },
    {
        name: 'list_open_chats',
        description: 'Customer chats waiting for the owner (handed off by the bot), with what each customer needs.',
        input_schema: strict({ properties: {}, required: [] }),
    },
    {
        name: 'reply_to_customer',
        description: 'Send the owner\'s message to a customer on WhatsApp, from the shop. Only works when the owner typed that customer\'s phone number in this message. The chat stays with the owner until hand_back.',
        input_schema: strict({ properties: { customer_phone: { type: 'string' }, message: { type: 'string' } }, required: ['customer_phone', 'message'] }),
    },
    {
        name: 'hand_back',
        description: 'Give a customer chat back to the bot. Only works when the owner typed that customer\'s phone number in this message.',
        input_schema: strict({ properties: { customer_phone: { type: 'string' } }, required: ['customer_phone'] }),
    },
];

const toWa = phone => {
    const d = String(phone || '').replace(/\D/g, '');
    const intl = d.startsWith('0') ? '233' + d.slice(1) : d;
    return 'whatsapp:+' + intl;
};

function periodRange(period) {
    const now = new Date(); // Ghana time = UTC
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    let from = day, to = new Date(day.getTime() + 86400000);
    if (period === 'yesterday') { from = new Date(day.getTime() - 86400000); to = day; }
    if (period === 'this_week') { from = new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86400000); }
    if (period === 'this_month') { from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)); }
    return { from: from.toISOString(), to: to.toISOString(), fromDate: from.toISOString().slice(0, 10), toDate: to.toISOString().slice(0, 10) };
}

const ownerHandlers = {
    async sales_summary(ctx, { period }) {
        const r = periodRange(period);
        const { data: orders } = await supabase.from('orders')
            .select('id, items, total_amount, payment_status, status, platform_fee, created_at')
            .eq('business_name', ctx.business.name).gte('created_at', r.from).lt('created_at', r.to);
        const counted = (orders || []).filter(o => !['cancelled', 'rejected'].includes(o.status));
        const sold = counted.filter(o => o.payment_status === 'paid' || o.status === 'delivered');
        const sales = sold.reduce((s, o) => s + (parseFloat(o.total_amount) || 0), 0);
        const fees = sold.reduce((s, o) => s + (parseFloat(o.platform_fee) || 0), 0);
        const { data: exp } = await supabase.from('ledger_entries').select('amount, category')
            .eq('business_name', ctx.business.name).eq('kind', 'expense').gte('entry_date', r.fromDate).lt('entry_date', r.toDate);
        const expenses = (exp || []).reduce((s, e) => s + (parseFloat(e.amount) || 0), 0);
        const items = {};
        for (const o of sold) for (const m of String(o.items || '').matchAll(/(\d+)x ([^,-]+?) - GHS/g)) items[m[2].trim()] = (items[m[2].trim()] || 0) + Number(m[1]);
        return {
            period, orders_total: counted.length, orders_paid_or_delivered: sold.length, still_open: counted.length - sold.length,
            sales_ghs: Number(money(sales)), expenses_ghs: Number(money(expenses)), delivagh_fees_ghs: Number(money(fees)),
            profit_ghs: Number(money(sales - expenses - fees)),
            top_items: Object.entries(items).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, qty]) => ({ name, qty })),
        };
    },
    async log_expense(ctx, { amount_ghs, category, description }) {
        const amount = parseFloat(amount_ghs);
        if (!(amount > 0)) return { error: 'Amount must be more than 0.' };
        await supabase.from('ledger_entries').insert({
            business_name: ctx.business.name, business_id: ctx.business.id ? String(ctx.business.id) : null,
            kind: 'expense', amount, category: category || 'other', description, source: 'whatsapp',
            entry_date: new Date().toISOString().slice(0, 10), // Ghana time = UTC
        });
        return { logged: true, amount_ghs: amount, category };
    },
    async list_open_chats(ctx) {
        const { data } = await supabase.from('conversations').select('customer_phone, customer_name, handoff_reason, last_message_at')
            .eq('business_name', ctx.business.name).eq('status', 'human');
        return { open: (data || []).map(c => ({ customer: localPhone(c.customer_phone), name: c.customer_name, needs: c.handoff_reason })) };
    },
    async reply_to_customer(ctx, { customer_phone, message }) {
        const to = toWa(customer_phone);
        const conv = await getConversation(ctx.business.name, to);
        const { data: last } = await supabase.from('messages').select('created_at')
            .eq('conversation_id', conv.id).eq('sender', 'customer').order('created_at', { ascending: false }).limit(1);
        await sendWhatsApp(to, message, { business: ctx.business });
        await ownerAnswers(conv, 'Owner replied');
        await logMessage(conv, { direction: 'out', sender: 'owner', body: message });
        const late = last?.length && Date.now() - Date.parse(last[0].created_at) > 24 * 60 * 60 * 1000;
        return { sent: true, to: localPhone(to), name: conv.customer_name || null, may_not_arrive: !!late };
    },
    async hand_back(ctx, { customer_phone }) {
        const conv = await getConversation(ctx.business.name, toWa(customer_phone));
        await setStatus(conv, 'bot');
        await supabase.from('support_tickets').update({ status: 'closed', closed_at: new Date().toISOString() })
            .eq('business_name', ctx.business.name).eq('customer_phone', conv.customer_phone).eq('status', 'open');
        return { handed_back: true, customer: localPhone(conv.customer_phone) };
    },
};

// Typed shortcuts that work even without Claude.
function quickCommand(text) {
    const t = String(text || '').trim();
    let m = /^reply\s+(\+?[\d ]{9,15})\s*[:,-]?\s+([\s\S]+)$/i.exec(t);
    if (m) return { name: 'reply_to_customer', input: { customer_phone: m[1].replace(/\s/g, ''), message: m[2].trim() } };
    m = /^hand\s*back\s+(\+?[\d ]{9,15})$/i.exec(t);
    if (m) return { name: 'hand_back', input: { customer_phone: m[1].replace(/\s/g, '') } };
    return null;
}

const SWIPE_HELP = 'To answer a customer, swipe on the message about them and reply. You can also type "reply", their number, then your message.';
const HAND_BACK = /^\s*hand\s*(it\s+|them\s+)?back[\s.!]*$/i;
const LOOKS_LIKE_COMMAND = /^\s*(reply|hand\s*back)\s+(to\s+)?\+?\d/i;
const ACCEPTS_ORDER = /^\s*(ok(ay)?|yes|accept(ed)?|confirm(ed)?|approved?|reject(ed)?|decline[d]?|cancel(led)?)(\s+(it|order|the order|booking|the booking))?[\s.!]*$/i;

/** The shop (of this owner) that already has a chat with this customer; a waiting chat first. */
async function shopChattingWith(shops, customerPhone) {
    const { data } = await supabase.from('conversations').select('business_name, status, last_message_at')
        .eq('customer_phone', toWa(customerPhone)).in('business_name', shops.map(s => s.name));
    const [chat] = (data || []).sort((a, b) => (b.status === 'human') - (a.status === 'human') || String(b.last_message_at || '').localeCompare(String(a.last_message_at || '')));
    return chat ? shops.find(s => s.name === chat.business_name) : null;
}

/**
 * Messages that go straight to one known customer, without Claude: the owner
 * swiped on an alert, or typed "reply 024… message" / "hand back 024…".
 * Returns { reply, aboutCustomer }, or null when the message is for the assistant.
 */
async function ownerWritesToCustomer({ shops, text, type, quotedId }) {
    let action = quickCommand(text), business = null;
    if (action) {
        business = await shopChattingWith(shops, action.input.customer_phone);
        if (!business) return { reply: `No customer with the number ${localPhone(toWa(action.input.customer_phone))} has chatted with your shop, so nothing was sent. Please check the number.` };
    } else if (LOOKS_LIKE_COMMAND.test(text)) {
        return { reply: `That number doesn't look complete, so nothing was sent. ${SWIPE_HELP}` };
    } else {
        const alert = await findAlert(quotedId, shops.map(s => s.name));
        if (!alert) return null;
        const message = String(text || '').trim();
        if (type && !['text', 'location'].includes(type)) return { reply: 'I can only pass on typed messages, so nothing was sent to the customer. Swipe on the message again and type your reply.' };
        if (alert.kind !== 'customer' && ACCEPTS_ORDER.test(message)) {
            return { reply: `Nothing was sent to the customer. To accept or cancel ${alert.kind === 'order' ? 'an order' : 'a booking'}, use your Delivagh dashboard.` };
        }
        business = shops.find(s => s.name === alert.business_name);
        action = HAND_BACK.test(message)
            ? { name: 'hand_back', input: { customer_phone: alert.customer_phone } }
            : { name: 'reply_to_customer', input: { customer_phone: alert.customer_phone, message } };
    }
    const aboutCustomer = { business_name: business.name, customer_phone: toWa(action.input.customer_phone) };
    let r;
    try { r = await ownerHandlers[action.name]({ business }, action.input); }
    catch (e) {
        console.error('[owner]', action.name, 'failed:', e.message);
        return { reply: `Sorry, that did not go through to ${localPhone(aboutCustomer.customer_phone)}. Please try again, or use Chats on your dashboard.`, aboutCustomer };
    }
    if (action.name === 'hand_back') return { reply: `✅ ${r.customer} is back with the bot.`, aboutCustomer };
    return {
        reply: `✅ Sent to ${r.name ? `${r.name} (${r.to})` : r.to}.` +
            (r.may_not_arrive ? '\n\n⚠️ They last wrote more than 24 hours ago, so WhatsApp may not deliver it. Call them if it is important.' : '') +
            '\n\nThe bot stays quiet with them. When you are done, swipe on this message and reply *hand back*.',
        aboutCustomer,
    };
}

/** The owner's assistant may only write to a customer whose number the owner typed. */
function typedNumber(text, phone) {
    const nine = String(phone || '').replace(/\D/g, '').slice(-9);
    return nine.length === 9 && String(text || '').replace(/\D/g, '').includes(nine);
}

async function replyAsOwnerAssistant({ business, text }) {
    const ctx = { business };
    if (!isConfigured()) return SWIPE_HELP;

    const system = `You are the back-office assistant for ${business.name}, talking on WhatsApp with the OWNER of the business (not a customer). ` +
        'Help them run the shop: sales and profit summaries, logging expenses (including from voice notes, e.g. "I bought gas for 150"), seeing chats waiting for them, replying to customers, and handing chats back to the bot. ' +
        'You see only this one message, not earlier ones. If it reads like an answer meant for a customer (an apology, a price, "come tomorrow", "yes we have it") and has no customer number in it, do not guess who it is for and do not log anything: say it was not sent to anyone, and that to answer a customer they should swipe on the message about that customer and reply. ' +
        'Use the tools; only report numbers that come from tool results. Keep replies short and clear for WhatsApp: *bold* with single asterisks (never **), no headings or tables. Currency is GHS. ' +
        `Today is ${new Date().toISOString().slice(0, 10)} (Ghana time).`;
    const messages = [{ role: 'user', content: text }];
    for (let round = 0; round < 6; round++) {
        const response = await createMessage({ model: MODEL(), max_tokens: 4000, output_config: { effort: 'low' }, system, tools: OWNER_TOOLS, messages });
        const toolUses = (response.content || []).filter(b => b.type === 'tool_use');
        if (response.stop_reason === 'refusal') return 'Sorry, I can’t help with that.';
        if (!toolUses.length) return (response.content || []).filter(b => b.type === 'text').map(b => b.text.trim()).join('\n\n') || 'Done.';
        messages.push({ role: 'assistant', content: response.content });
        const results = [];
        for (const t of toolUses) {
            let result;
            try {
                result = ['reply_to_customer', 'hand_back'].includes(t.name) && !(typedNumber(text, t.input?.customer_phone) && await shopChattingWith([business], t.input.customer_phone))
                    ? { error: 'Nothing was sent. The owner did not type the number of a customer who has chatted with this shop. ' + SWIPE_HELP }
                    : await ownerHandlers[t.name](ctx, t.input || {});
            }
            catch (e) { result = { error: e.message }; }
            results.push({ type: 'tool_result', tool_use_id: t.id, content: JSON.stringify(result), ...(result.error ? { is_error: true } : {}) });
        }
        messages.push({ role: 'user', content: results });
    }
    return 'Done.';
}

module.exports = { replyAsOwnerAssistant, ownerWritesToCustomer, ownerHandlers, quickCommand, OWNER_TOOLS, toWa, periodRange };
