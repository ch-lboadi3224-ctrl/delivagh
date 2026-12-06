// Owner mode: when the shop owner messages the WhatsApp number from their own
// phone, they talk to a back-office assistant instead of the shop bot: sales
// summaries, expenses, and replying to customers during a takeover.
const supabase = require('../supabase');
const { MODEL, createMessage, isConfigured } = require('./claude');
const { sendWhatsApp } = require('../whatsappSend');
const { getConversation, logMessage, setStatus } = require('./conversations');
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
        description: 'Send the owner\'s message to a customer on WhatsApp, from the shop. The chat stays with the owner until hand_back.',
        input_schema: strict({ properties: { customer_phone: { type: 'string' }, message: { type: 'string' } }, required: ['customer_phone', 'message'] }),
    },
    {
        name: 'hand_back',
        description: 'Give a customer chat back to the bot.',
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
        if (conv.status !== 'human') await setStatus(conv, 'human', 'Owner replied');
        await sendWhatsApp(to, message, { business: ctx.business });
        await logMessage(conv, { direction: 'out', sender: 'owner', body: message });
        return { sent: true, to: localPhone(to) };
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

async function replyAsOwnerAssistant({ business, text }) {
    const ctx = { business };
    const quick = quickCommand(text);
    if (quick) {
        const r = await ownerHandlers[quick.name](ctx, quick.input);
        return quick.name === 'reply_to_customer' ? `✅ Sent to ${r.to}.` : `✅ ${r.customer} is back with the bot.`;
    }
    if (!isConfigured()) return 'Owner mode: type "reply <number> <message>" or "hand back <number>".';

    const system = `You are the back-office assistant for ${business.name}, talking on WhatsApp with the OWNER of the business (not a customer). ` +
        'Help them run the shop: sales and profit summaries, logging expenses (including from voice notes, e.g. "I bought gas for 150"), seeing chats waiting for them, replying to customers, and handing chats back to the bot. ' +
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
            try { result = await ownerHandlers[t.name](ctx, t.input || {}); }
            catch (e) { result = { error: e.message }; }
            results.push({ type: 'tool_result', tool_use_id: t.id, content: JSON.stringify(result), ...(result.error ? { is_error: true } : {}) });
        }
        messages.push({ role: 'user', content: results });
    }
    return 'Done.';
}

module.exports = { replyAsOwnerAssistant, ownerHandlers, quickCommand, OWNER_TOOLS, toWa, periodRange };
