// Unit tests for the Claude agent's tools, the owner assistant and the inbound
// router. Supabase, WhatsApp and Claude are all faked; nothing leaves the machine.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

Object.assign(process.env, {
    SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
    META_ACCESS_TOKEN: 'meta', META_PHONE_NUMBER_ID: '1000', GROQ_API_KEY: 'g', NODE_ENV: 'test',
});
delete process.env.ANTHROPIC_API_KEY;

const { createFakeSupabase } = require('../support/fakeSupabase');
const axios = require('axios');

const CUSTOMER = 'whatsapp:+233241112222';
const OWNER = '0209998888';
const OWNER_WA = '233209998888'; // the form WhatsApp sends to
const seed = () => ({
    businesses: [
        { id: 'p1', name: 'Grace Pharmacy', business_name: 'Grace Pharmacy', status: 'active', ai_engine: 'agent', industry: 'pharmacy', owner_phone: OWNER, owner_last_seen_at: new Date().toISOString(), transaction_fee_pct: 2 },
        { id: 'r1', name: 'Mama Kitchen', business_name: 'Mama Kitchen', status: 'active', ai_engine: 'legacy' },
    ],
    registered_businesses: [{ id: 'rb1', business_name: 'Grace Pharmacy' }, { id: 'rb2', business_name: 'Mama Kitchen' }],
    business_settings: [{ business_name: 'Grace Pharmacy', is_open: true, delivery_fee: 10, auto_accept: false }],
    menus: [
        { id: 'i1', business_name: 'Grace Pharmacy', item_name: 'Paracetamol 500mg (24 tabs)', item_price: 12, available: true, stock: 5 },
        { id: 'i2', business_name: 'Grace Pharmacy', item_name: 'Amoxicillin 500mg', item_price: 45, available: true, requires_prescription: true },
        { id: 'i3', business_name: 'Grace Pharmacy', item_name: 'Blood pressure check', item_price: 20, available: true, item_type: 'service', duration_minutes: 30 },
        { id: 'k1', business_name: 'Mama Kitchen', item_name: 'Jollof Rice', item_price: 30, available: true },
    ],
    customer_sessions: [{ id: 's1', customer_phone: CUSTOMER, business_name: 'Grace Pharmacy', phase: 'browsing', cart: [], created_at: '2026-12-01T00:00:00Z' }],
    orders: [], bookings: [], conversations: [], messages: [], support_tickets: [], ledger_entries: [], customers: [], processed_messages: [], conversation_history: [], carts: [],
});

let fake, sent;
beforeEach(() => {
    fake = createFakeSupabase(seed());
    fake.install();
    sent = [];
    axios.defaults.adapter = async config => {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        sent.push({ to: body.to, text: body.text?.body || body.interactive?.body?.text || '', body });
        return { data: { messages: [{ id: 'wamid.x' }] }, status: 200, statusText: 'OK', headers: {}, config, request: {} };
    };
});

const { handlers } = require('../../services/agent/tools');
const { setClaudeCall } = require('../../services/agent/claude');
const { routeInbound } = require('../../services/inboundRouter');
const { ownerWritesToCustomer } = require('../../services/agent/owner');

const business = () => fake.db.businesses[0];
const ctx = () => ({ business: business(), settings: fake.db.business_settings[0], session: fake.db.customer_sessions[0], customerPhone: CUSTOMER, after: [] });

test('add_to_cart takes the price from the catalogue and respects stock', async () => {
    const c = ctx();
    const r = await handlers.add_to_cart(c, { item_id: 'i1', quantity: 2, note: '' });
    assert.equal(r.cart.subtotal_ghs, 24);
    assert.equal(c.session.cart[0].item_price, 12);
    const tooMany = await handlers.add_to_cart(c, { item_id: 'i1', quantity: 9, note: '' });
    assert.match(tooMany.error, /Only 5 left/);
    const service = await handlers.add_to_cart(c, { item_id: 'i3', quantity: 1, note: '' });
    assert.match(service.error, /service/);
    const unknown = await handlers.add_to_cart(c, { item_id: 'nope', quantity: 1, note: '' });
    assert.ok(unknown.error);
});

test('checkout places the order at catalogue prices, with fee, stock and owner alert', async () => {
    const c = ctx();
    await handlers.add_to_cart(c, { item_id: 'i1', quantity: 2, note: '' });
    c.session.cart[0].item_price = 1; // a stale or tampered cart price is ignored
    const r = await handlers.checkout(c, { delivery_type: 'delivery', delivery_address: 'Ahodwo, Kumasi', payment_method: 'cash', momo_number: '', customer_name: 'Akua', order_note: '', prescription_confirmed: false });
    assert.equal(r.total_ghs, 34); // 2 × 12 + delivery 10
    const order = fake.db.orders[0];
    assert.equal(order.total_amount, 34);
    assert.equal(order.platform_fee, 0.68);
    assert.equal(order.source, 'agent');
    assert.equal(fake.db.menus.find(m => m.id === 'i1').stock, 3);
    assert.equal(c.after.length, 1);
    await c.after[0]();
    assert.ok(sent.some(m => m.to === OWNER_WA && /New order/.test(m.text)));
});

test('prescription-only items need a confirmed prescription', async () => {
    const c = ctx();
    await handlers.add_to_cart(c, { item_id: 'i2', quantity: 1, note: '' });
    const r = await handlers.checkout(c, { delivery_type: 'pickup', delivery_address: '', payment_method: 'cash', momo_number: '', customer_name: '', order_note: '', prescription_confirmed: false });
    assert.match(r.error, /prescription/);
    const ok = await handlers.checkout(c, { delivery_type: 'pickup', delivery_address: '', payment_method: 'cash', momo_number: '', customer_name: '', order_note: '', prescription_confirmed: true });
    assert.ok(ok.order_number);
    assert.match(fake.db.orders[0].special_instructions, /PRESCRIPTION TO BE CHECKED/);
});

test('bookings: free slots skip taken times, and a taken time cannot be booked', async () => {
    const c = ctx();
    const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const free = await handlers.list_available_slots(c, { service_item_id: 'i3', date });
    assert.ok(free.free_times.includes('10:00'));
    const b = await handlers.book_appointment(c, { service_item_id: 'i3', start: `${date} 10:00`, customer_name: 'Kofi', notes: '' });
    assert.equal(b.booked, true);
    const again = await handlers.list_available_slots(c, { service_item_id: 'i3', date });
    assert.ok(!again.free_times.includes('10:00'));
    const clash = await handlers.book_appointment(c, { service_item_id: 'i3', start: `${date} 10:00`, customer_name: 'Ama', notes: '' });
    assert.ok(clash.error);
});

test('bookings: a late afternoon time on a long day can be booked, up to closing', async () => {
    Object.assign(fake.db.business_settings[0], { open_time: '08:00', close_time: '20:00' });
    const c = ctx();
    const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const free = await handlers.list_available_slots(c, { service_item_id: 'i3', date });
    assert.ok(free.free_times.includes('17:00'));
    const b = await handlers.book_appointment(c, { service_item_id: 'i3', start: `${date} 17:00`, customer_name: 'Esi', notes: '' });
    assert.equal(b.booked, true);
    const late = await handlers.book_appointment(c, { service_item_id: 'i3', start: `${date} 20:00`, customer_name: 'Esi', notes: '' });
    assert.ok(late.error);
});

// Fake Claude: a list of turns; each turn is either tool calls or a text reply.
function scriptClaude(turns) {
    const calls = [];
    setClaudeCall(async params => {
        calls.push(params);
        const turn = turns.shift();
        if (!turn) throw new Error('no more scripted turns');
        if (turn.tools) return { stop_reason: 'tool_use', content: turn.tools.map((t, i) => ({ type: 'tool_use', id: 'tu' + calls.length + i, name: t[0], input: t[1] })) };
        return { stop_reason: 'end_turn', content: [{ type: 'text', text: turn.text }] };
    });
    return calls;
}

test('router: an agent shop is answered by Claude, and the chat is logged', async () => {
    const calls = scriptClaude([{ tools: [['add_to_cart', { item_id: 'i1', quantity: 1, note: '' }]] }, { text: 'Added *Paracetamol*. Anything else?' }]);
    const r = await routeInbound({ fromNumber: CUSTOMER, text: 'I need paracetamol', meta: { type: 'text' } });
    assert.equal(r.reply, 'Added *Paracetamol*. Anything else?');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].output_config.effort, 'low');
    assert.ok(calls[0].system[0].cache_control, 'shop prompt is cached');
    assert.match(calls[0].system[0].text, /Paracetamol 500mg/);
    assert.equal(fake.db.messages.length, 2);
    assert.deepEqual(fake.db.messages.map(m => m.sender), ['customer', 'bot']);
});

test('router: a handoff pauses the bot and forwards later messages to the owner', async () => {
    scriptClaude([{ tools: [['handoff_to_human', { kind: 'complaint', summary: 'Wrong item delivered' }]] }, { text: "I'm sorry! The pharmacist will reply here shortly." }]);
    const r = await routeInbound({ fromNumber: CUSTOMER, text: 'you sent the wrong thing', meta: {} });
    for (const fn of r.after) await fn();
    assert.equal(fake.db.conversations[0].status, 'human');
    assert.equal(fake.db.support_tickets.length, 1);
    assert.ok(sent.some(m => m.to === OWNER_WA && /Complaint/.test(m.text)));

    const calls = scriptClaude([]);
    const quiet = await routeInbound({ fromNumber: CUSTOMER, text: 'hello??', meta: {} });
    assert.equal(quiet.reply, '');
    assert.equal(calls.length, 0, 'Claude is not called while a person has the chat');
    assert.ok(sent.some(m => /hello\?\?/.test(m.text)));

    const { reply: back } = await ownerWritesToCustomer({ shops: [business()], text: 'reply 0241112222 So sorry, a rider is bringing the right one now' });
    assert.match(back, /Sent/);
    assert.ok(sent.some(m => m.to === '233241112222' && /rider/.test(m.text)));
    await ownerWritesToCustomer({ shops: [business()], text: 'hand back 0241112222' });
    assert.equal(fake.db.conversations[0].status, 'bot');
    assert.equal(fake.db.support_tickets[0].status, 'closed');
});

test('router: if Claude fails, the legacy engine answers', async () => {
    setClaudeCall(async () => { throw new Error('API down'); });
    const r = await routeInbound({ fromNumber: CUSTOMER, text: 'hello', meta: {} });
    assert.equal(typeof r.reply, 'string');
    assert.ok(fake.db.messages.some(m => m.sender === 'system' && /API down/.test(m.body)));
});

test('router: legacy shops never call Claude', async () => {
    fake.db.customer_sessions[0].business_name = 'Mama Kitchen';
    const calls = scriptClaude([]);
    await routeInbound({ fromNumber: CUSTOMER, text: 'menu', meta: {} });
    assert.equal(calls.length, 0);
});

test('owner mode: the owner talks to the back-office assistant', async () => {
    const calls = scriptClaude([{ tools: [['log_expense', { amount_ghs: 150, category: 'gas', description: 'gas refill' }]] }, { text: 'Logged *GHS 150* for gas.' }]);
    const r = await routeInbound({ fromNumber: 'whatsapp:+233209998888', text: 'I bought gas for 150', meta: {} });
    assert.equal(r.reply, 'Logged *GHS 150* for gas.');
    assert.equal(calls[0].tools[0].name, 'sales_summary');
    assert.equal(fake.db.ledger_entries[0].amount, 150);
});

test('router: once a MoMo order is paid, the chat leaves the OTP step', async () => {
    fake.db.orders.push({ id: 'o9', business_name: 'Grace Pharmacy', payment_status: 'paid' });
    Object.assign(fake.db.customer_sessions[0], { phase: 'awaiting_momo_otp', pending_order_id: 'o9' });
    const calls = scriptClaude([{ text: 'About 30 minutes.' }]);
    const r = await routeInbound({ fromNumber: CUSTOMER, text: 'how long will it take?', meta: {} });
    assert.equal(r.reply, 'About 30 minutes.');
    assert.equal(calls.length, 1);
    assert.equal(fake.db.customer_sessions[0].phase, 'idle');
});

test('reminders: a booking 2 hours away gets one reminder', async () => {
    const { runBookingReminders } = require('../../services/agent/reminders');
    const now = Date.now();
    fake.db.bookings.push(
        { id: 'b1', business_name: 'Grace Pharmacy', customer_phone: CUSTOMER, service_name: 'Blood pressure check', starts_at: new Date(now + 90 * 60000).toISOString(), status: 'booked', reminder_sent_at: null },
        { id: 'b2', business_name: 'Grace Pharmacy', customer_phone: CUSTOMER, service_name: 'Blood pressure check', starts_at: new Date(now + 5 * 3600000).toISOString(), status: 'booked', reminder_sent_at: null },
    );
    assert.equal(await runBookingReminders(now), 1);
    assert.equal(await runBookingReminders(now), 0, 'not sent twice');
    assert.ok(sent.some(m => /Reminder/.test(m.text) && /Blood pressure check/.test(m.text)));
});

test('reminders: the owner is nudged once when a handed-off customer waits 30 minutes', async () => {
    const { runHandoffNudges } = require('../../services/agent/reminders');
    const old = new Date(Date.now() - 40 * 60000).toISOString();
    fake.db.conversations.push({ id: 'c1', business_name: 'Grace Pharmacy', customer_phone: CUSTOMER, status: 'human', handoff_reason: 'Wrong item', last_message_at: old, human_since: old });
    fake.db.messages.push({ id: 'm1', conversation_id: 'c1', sender: 'customer', body: 'hello?', created_at: old });
    assert.equal(await runHandoffNudges(), 1);
    assert.equal(await runHandoffNudges(), 0, 'only once');
    assert.ok(sent.some(m => m.to === OWNER_WA && /waiting 30 minutes/.test(m.text)));
});
