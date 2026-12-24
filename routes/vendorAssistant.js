// Dashboard API for the AI assistant pages: Chats, Bookings, FAQs, Money and the
// assistant settings. Mounted inside routes/vendorApi.js, so every request is
// already a logged-in vendor (req.vendorUser), and every query is limited to the
// businesses that vendor owns.
const express = require('express');
const supabase = require('../services/supabase');
const { getVendorBusinessNames } = require('../services/orderNotices');
const { sendWhatsApp } = require('../services/whatsappSend');
const { logMessage, setStatus, ownerAnswers } = require('../services/agent/conversations');
const { periodRange } = require('../services/agent/owner');
const { INDUSTRIES } = require('../services/agent/industries');
const { alertPhone } = require('../services/shopSetup');
const { usageByShop } = require('../services/planLimits');

const router = express.Router();

// Every handler gets req.names (the vendor's business names) or a 403.
router.use(async (req, res, next) => {
    try {
        req.names = await getVendorBusinessNames(req.vendorUser.id);
        if (!req.names.length) return res.status(403).json({ error: 'No business linked to this account' });
        next();
    } catch (e) {
        next(e);
    }
});

const wrap = fn => (req, res, next) => fn(req, res).catch(next);
const fail = (res, error, status = 500) => res.status(status).json({ error: error.message || String(error) });
const owns = (req, row) => row && req.names.includes(row.business_name);
const text = (v, max) => String(v ?? '').trim().slice(0, max);

async function ownedRow(req, table, id, columns = '*') {
    const { data } = await supabase.from(table).select(columns).eq('id', id).maybeSingle();
    return owns(req, data) ? data : null;
}

// ── Chats ──────────────────────────────────────────────

// GET /chats?status=human — newest first, with the last message
router.get('/chats', wrap(async (req, res) => {
    let q = supabase.from('conversations').select('*').in('business_name', req.names)
        .order('last_message_at', { ascending: false }).limit(Math.min(parseInt(req.query.limit, 10) || 100, 300));
    if (['bot', 'human'].includes(req.query.status)) q = q.eq('status', req.query.status);
    const { data: chats, error } = await q;
    if (error) return fail(res, error);
    const withLast = await Promise.all((chats || []).map(async c => {
        const { data: last } = await supabase.from('messages').select('sender, body, created_at')
            .eq('conversation_id', c.id).order('created_at', { ascending: false }).limit(1);
        return { ...c, last_message: last?.[0] || null };
    }));
    res.json({ chats: withLast });
}));

// GET /chats/:id/messages — oldest first
router.get('/chats/:id/messages', wrap(async (req, res) => {
    const chat = await ownedRow(req, 'conversations', req.params.id);
    if (!chat) return res.status(404).json({ error: 'Chat not found' });
    const { data, error } = await supabase.from('messages').select('id, direction, sender, body, created_at')
        .eq('conversation_id', chat.id).order('created_at', { ascending: false }).limit(200);
    if (error) return fail(res, error);
    res.json({ chat, messages: (data || []).reverse() });
}));

// POST /chats/:id/takeover — the owner answers from now on; the bot stays quiet
router.post('/chats/:id/takeover', wrap(async (req, res) => {
    const chat = await ownedRow(req, 'conversations', req.params.id);
    if (!chat) return res.status(404).json({ error: 'Chat not found' });
    await setStatus(chat, 'human', text(req.body?.reason, 200) || 'Taken over from the dashboard');
    await logMessage(chat, { direction: 'out', sender: 'system', body: 'Owner took over the chat' });
    res.json({ success: true, status: 'human' });
}));

// POST /chats/:id/reply { message } — sent to the customer from the shop
router.post('/chats/:id/reply', wrap(async (req, res) => {
    const message = text(req.body?.message, 4000);
    if (!message) return res.status(400).json({ error: 'Message is empty' });
    const chat = await ownedRow(req, 'conversations', req.params.id);
    if (!chat) return res.status(404).json({ error: 'Chat not found' });
    await ownerAnswers(chat, 'Owner replied from the dashboard');
    try {
        await sendWhatsApp(chat.customer_phone, message, { business: chat.business_name });
    } catch (e) {
        return res.status(502).json({ error: 'WhatsApp did not accept the message: ' + e.message });
    }
    await logMessage(chat, { direction: 'out', sender: 'owner', body: message });
    res.json({ success: true });
}));

// POST /chats/:id/handback — the bot answers again; open tickets are closed
router.post('/chats/:id/handback', wrap(async (req, res) => {
    const chat = await ownedRow(req, 'conversations', req.params.id);
    if (!chat) return res.status(404).json({ error: 'Chat not found' });
    await setStatus(chat, 'bot');
    await supabase.from('support_tickets').update({ status: 'closed', closed_at: new Date().toISOString() })
        .eq('business_name', chat.business_name).eq('customer_phone', chat.customer_phone).eq('status', 'open');
    await logMessage(chat, { direction: 'out', sender: 'system', body: 'Chat handed back to the bot' });
    res.json({ success: true, status: 'bot' });
}));

// ── Bookings ───────────────────────────────────────────

const BOOKING_STATUSES = ['booked', 'cancelled', 'done', 'no_show'];

// GET /bookings?from=YYYY-MM-DD&days=14
router.get('/bookings', wrap(async (req, res) => {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? new Date(req.query.from + 'T00:00:00Z') : new Date(Date.now() - 86400000);
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 14, 1), 90);
    const { data, error } = await supabase.from('bookings').select('*').in('business_name', req.names)
        .gte('starts_at', from.toISOString()).lt('starts_at', new Date(from.getTime() + days * 86400000).toISOString())
        .order('starts_at', { ascending: true }).limit(500);
    if (error) return fail(res, error);
    res.json({ bookings: data || [] });
}));

// POST /bookings/:id/status { status, notify } — cancelling tells the customer by default
router.post('/bookings/:id/status', wrap(async (req, res) => {
    const status = String(req.body?.status || '');
    if (!BOOKING_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    const booking = await ownedRow(req, 'bookings', req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    const { error } = await supabase.from('bookings').update({ status }).eq('id', booking.id);
    if (error) return fail(res, error);
    let notified = false;
    if (status === 'cancelled' && req.body?.notify !== false) {
        const when = new Date(booking.starts_at).toISOString().replace('T', ' at ').slice(0, 19);
        notified = await sendWhatsApp(booking.customer_phone,
            `Sorry, your *${booking.service_name}* at *${booking.business_name}* on ${when.slice(0, 16)} has been cancelled by the shop. Reply here to book another time.`, { business: booking.business_name })
            .then(() => true).catch(() => false);
    }
    res.json({ success: true, notified });
}));

// ── FAQs ───────────────────────────────────────────────

router.get('/faqs', wrap(async (req, res) => {
    const { data, error } = await supabase.from('faqs').select('*').in('business_name', req.names).order('created_at', { ascending: true });
    if (error) return fail(res, error);
    res.json({ faqs: data || [] });
}));

router.post('/faqs', wrap(async (req, res) => {
    const question = text(req.body?.question, 300), answer = text(req.body?.answer, 2000);
    const business = req.body?.business_name && req.names.includes(req.body.business_name) ? req.body.business_name : req.names[0];
    if (!question || !answer) return res.status(400).json({ error: 'Question and answer are required' });
    const { data, error } = await supabase.from('faqs').insert({ business_name: business, question, answer }).select().single();
    if (error) return fail(res, error);
    res.json({ faq: data });
}));

router.put('/faqs/:id', wrap(async (req, res) => {
    const faq = await ownedRow(req, 'faqs', req.params.id);
    if (!faq) return res.status(404).json({ error: 'FAQ not found' });
    const question = text(req.body?.question, 300), answer = text(req.body?.answer, 2000);
    if (!question || !answer) return res.status(400).json({ error: 'Question and answer are required' });
    const { error } = await supabase.from('faqs').update({ question, answer }).eq('id', faq.id);
    if (error) return fail(res, error);
    res.json({ success: true });
}));

router.delete('/faqs/:id', wrap(async (req, res) => {
    const faq = await ownedRow(req, 'faqs', req.params.id);
    if (!faq) return res.status(404).json({ error: 'FAQ not found' });
    const { error } = await supabase.from('faqs').delete().eq('id', faq.id);
    if (error) return fail(res, error);
    res.json({ success: true });
}));

// ── Money ──────────────────────────────────────────────

const PERIODS = ['today', 'yesterday', 'this_week', 'this_month'];

// GET /money?period=this_month — sales, expenses, Delivagh fees and profit, plus the entries
router.get('/money', wrap(async (req, res) => {
    const period = PERIODS.includes(req.query.period) ? req.query.period : 'this_month';
    const r = periodRange(period);
    const [{ data: orders, error: e1 }, { data: entries, error: e2 }] = await Promise.all([
        supabase.from('orders').select('id, total_amount, payment_status, status, platform_fee, created_at')
            .in('business_name', req.names).gte('created_at', r.from).lt('created_at', r.to),
        supabase.from('ledger_entries').select('*').in('business_name', req.names)
            .gte('entry_date', r.fromDate).lt('entry_date', r.toDate).order('created_at', { ascending: false }).limit(500),
    ]);
    if (e1 || e2) return fail(res, e1 || e2);
    const counted = (orders || []).filter(o => !['cancelled', 'rejected'].includes(o.status));
    const sold = counted.filter(o => o.payment_status === 'paid' || o.status === 'delivered');
    const sum = (list, f) => Math.round(list.reduce((s, x) => s + (parseFloat(f(x)) || 0), 0) * 100) / 100;
    const sales = sum(sold, o => o.total_amount);
    const fees = sum(sold, o => o.platform_fee);
    const expenses = sum((entries || []).filter(e => e.kind === 'expense'), e => e.amount);
    res.json({
        period, from: r.fromDate, to: r.toDate,
        summary: { orders: counted.length, paid_or_delivered: sold.length, sales, expenses, fees, profit: Math.round((sales - expenses - fees) * 100) / 100 },
        entries: entries || [],
    });
}));

// POST /money/expense { amount, category, description, entry_date }
router.post('/money/expense', wrap(async (req, res) => {
    const amount = parseFloat(req.body?.amount);
    if (!(amount > 0) || amount > 10000000) return res.status(400).json({ error: 'Enter an amount above 0' });
    const business = req.body?.business_name && req.names.includes(req.body.business_name) ? req.body.business_name : req.names[0];
    const row = {
        business_name: business, kind: 'expense', amount, source: 'dashboard',
        category: text(req.body?.category, 40) || 'other', description: text(req.body?.description, 300),
    };
    // Ghana time = UTC
    row.entry_date = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.entry_date || '') ? req.body.entry_date : new Date().toISOString().slice(0, 10);
    const { data, error } = await supabase.from('ledger_entries').insert(row).select().single();
    if (error) return fail(res, error);
    res.json({ entry: data });
}));

// DELETE /money/:id — only expenses (sales come from orders)
router.delete('/money/:id', wrap(async (req, res) => {
    const entry = await ownedRow(req, 'ledger_entries', req.params.id);
    if (!entry) return res.status(404).json({ error: 'Entry not found' });
    if (entry.kind !== 'expense') return res.status(400).json({ error: 'Sales come from orders and cannot be deleted here' });
    const { error } = await supabase.from('ledger_entries').delete().eq('id', entry.id);
    if (error) return fail(res, error);
    res.json({ success: true });
}));

// ── Assistant settings ─────────────────────────────────

const PUBLIC_BUSINESS = 'id, name, status, industry, ai_engine, owner_phone, description, modules, plan, transaction_fee_pct, whatsapp_phone_number_id';

router.get('/assistant', wrap(async (req, res) => {
    const [{ data: businesses, error }, { data: plans }, usage] = await Promise.all([
        supabase.from('businesses').select(PUBLIC_BUSINESS).in('name', req.names),
        supabase.from('plans').select('*').order('price_ghs', { ascending: true }),
        usageByShop().catch(e => { console.error('[assistant] plan usage:', e.message); return null; }),
    ]);
    if (error) return fail(res, error);
    const industries = Object.entries(INDUSTRIES).map(([id, i]) => ({ id, label: i.label }));
    // Only this vendor's own shops: usageByShop counts every shop.
    const own = usage && Object.fromEntries(req.names.filter(n => usage[n]).map(n => [n, usage[n]]));
    res.json({ usage: own, businesses: businesses || [], plans: plans || [], industries });
}));

// POST /assistant { ai_engine, industry, owner_phone, description, business_name }
// Plan and fees are changed by Delivagh only.
router.post('/assistant', wrap(async (req, res) => {
    const name = req.body?.business_name && req.names.includes(req.body.business_name) ? req.body.business_name : req.names[0];
    const update = {};
    if (['legacy', 'agent'].includes(req.body?.ai_engine)) update.ai_engine = req.body.ai_engine;
    if (INDUSTRIES[req.body?.industry]) update.industry = req.body.industry;
    if (req.body?.owner_phone !== undefined) {
        const d = String(req.body.owner_phone).replace(/\D/g, '');
        if (d && !/^(0\d{9}|233\d{9})$/.test(d)) return res.status(400).json({ error: 'Owner WhatsApp number must look like 024XXXXXXX' });
        // A connected number that is not on the WhatsApp Business app has nobody reading it.
        const own = d ? await waAccounts.accountFor(name) : null;
        if (own?.status === 'connected' && !own.coexistence && alertPhone(own.display_phone_number) === alertPhone(d)) {
            return res.status(400).json({ error: 'You could not read alerts on this number, because it is connected to your assistant and not on the WhatsApp Business app. Use a different number.' });
        }
        update.owner_phone = d || null;
    }
    if (req.body?.description !== undefined) update.description = text(req.body.description, 600);
    if (!Object.keys(update).length) return res.status(400).json({ error: 'Nothing to change' });
    const { error } = await supabase.from('businesses').update(update).eq('name', name);
    if (error) return fail(res, error);
    res.json({ success: true, updated: Object.keys(update) });
}));

// ── The shop's own WhatsApp number (Meta Embedded Signup) ──

const waAccounts = require('../services/whatsappAccounts');

async function ownedBusiness(req) {
    const name = req.body?.business_name && req.names.includes(req.body.business_name) ? req.body.business_name : req.names[0];
    const { data } = await supabase.from('businesses').select('id, name, status, owner_phone').eq('name', name).maybeSingle();
    return data || null;
}

// GET /whatsapp — which number the shop's customers write to, and what the
// dashboard needs to start Embedded Signup (the app and configuration ids are public).
router.get('/whatsapp', wrap(async (req, res) => {
    const name = req.query.business_name && req.names.includes(req.query.business_name) ? req.query.business_name : req.names[0];
    const account = waAccounts.publicAccount(await waAccounts.accountFor(name));
    res.json({
        business_name: name,
        account: account && account.status === 'connected' ? account : null,
        last: account && account.status !== 'connected' ? account : null,
        signup: waAccounts.isConfigured()
            ? { app_id: process.env.META_APP_ID, config_id: process.env.META_ES_CONFIG_ID, graph_version: process.env.META_GRAPH_VERSION || 'v24.0' }
            : null,
    });
}));

// POST /whatsapp/connect { code, phone_number_id, waba_id, coexistence }
router.post('/whatsapp/connect', wrap(async (req, res) => {
    const business = await ownedBusiness(req);
    if (!business) return res.status(404).json({ error: 'Shop not found' });
    if (business.status !== 'active') return res.status(403).json({ error: 'Your shop needs to be approved before you connect a number' });
    try {
        const account = await waAccounts.connectAccount({
            business,
            code: String(req.body?.code || ''),
            phoneNumberId: req.body?.phone_number_id,
            wabaId: req.body?.waba_id,
            coexistence: req.body?.coexistence === true,
        });
        res.json({ success: true, account });
    } catch (e) {
        res.status(e.status || 500).json({ error: e.message });
    }
}));

// POST /whatsapp/disconnect — customers go back to the shared Delivagh number
router.post('/whatsapp/disconnect', wrap(async (req, res) => {
    const business = await ownedBusiness(req);
    if (!business) return res.status(404).json({ error: 'Shop not found' });
    const account = await waAccounts.disconnectAccount(business, 'Disconnected from the dashboard');
    res.json({ success: true, account });
}));

module.exports = router;
