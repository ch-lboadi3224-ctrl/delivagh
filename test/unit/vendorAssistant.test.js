// Dashboard API for the assistant pages (routes/vendorAssistant.js), against the
// fake Supabase. Checks that vendors only ever see and change their own shop.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');

Object.assign(process.env, {
    SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
    META_ACCESS_TOKEN: 'meta', META_PHONE_NUMBER_ID: '1000', NODE_ENV: 'test',
});

const express = require('express');
const axios = require('axios');
const { createFakeSupabase } = require('../support/fakeSupabase');

const users = { 'tok-ama': { id: 'u-ama', email: 'ama@test' }, 'tok-kofi': { id: 'u-kofi', email: 'kofi@test' } };
const today = new Date().toISOString().slice(0, 10);
const seed = () => ({
    businesses: [
        { id: 'b1', name: 'Ama Kitchen', user_id: 'u-ama', status: 'active', ai_engine: 'agent', industry: 'restaurant', plan: 'business' },
        { id: 'b2', name: 'Kofi Pharmacy', user_id: 'u-kofi', status: 'active', ai_engine: 'agent', industry: 'pharmacy' },
    ],
    conversations: [
        { id: 'c1', business_name: 'Ama Kitchen', customer_phone: 'whatsapp:+233241112222', status: 'bot', last_message_at: '2026-12-05T10:00:00Z' },
        { id: 'c2', business_name: 'Kofi Pharmacy', customer_phone: 'whatsapp:+233243334444', status: 'human', last_message_at: '2026-12-05T11:00:00Z' },
    ],
    messages: [{ id: 'm1', conversation_id: 'c1', business_name: 'Ama Kitchen', customer_phone: 'whatsapp:+233241112222', direction: 'in', sender: 'customer', body: 'hi', created_at: '2026-12-05T10:00:00Z' }],
    support_tickets: [], faqs: [], plans: [{ id: 'starter', name: 'Starter', price_ghs: 100 }],
    bookings: [{ id: 'k1', business_name: 'Kofi Pharmacy', customer_phone: 'whatsapp:+233243334444', service_name: 'BP check', starts_at: new Date(Date.now() + 86400000).toISOString(), status: 'booked' }],
    orders: [
        { id: 'o1', business_name: 'Ama Kitchen', total_amount: 100, payment_status: 'paid', status: 'confirmed', platform_fee: 2, created_at: new Date().toISOString() },
        { id: 'o2', business_name: 'Ama Kitchen', total_amount: 50, payment_status: 'pending', status: 'pending', created_at: new Date().toISOString() },
    ],
    ledger_entries: [{ id: 'l1', business_name: 'Ama Kitchen', kind: 'sale', amount: 100, order_id: 'o1', entry_date: today }],
});

// Requests to the local test server use the real fetch.
const nodeFetch = globalThis.fetch;
let fake, server, base, sent;
before(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/vendor', require('../../routes/vendorApi'));
    await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}/api/vendor`;
});
after(() => server.close());
beforeEach(() => {
    fake = createFakeSupabase(seed(), { users });
    fake.install(nodeFetch);
    sent = [];
    axios.defaults.adapter = async config => {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        sent.push({ to: body.to, text: body.text?.body || '' });
        return { data: { messages: [{ id: 'w' }] }, status: 200, statusText: 'OK', headers: {}, config, request: {} };
    };
});

async function call(token, method, path, body) {
    const r = await nodeFetch(base + path, {
        method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
}

test('chats: a vendor lists, takes over, replies to and hands back only their own chats', async () => {
    const list = await call('tok-ama', 'GET', '/chats');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.chats.map(c => c.id), ['c1']);
    assert.equal(list.body.chats[0].last_message.body, 'hi');

    assert.equal((await call('tok-ama', 'GET', '/chats/c2/messages')).status, 404, "another shop's chat is hidden");
    assert.equal((await call('tok-ama', 'POST', '/chats/c2/reply', { message: 'x' })).status, 404);

    assert.equal((await call('tok-ama', 'POST', '/chats/c1/takeover')).body.status, 'human');
    const reply = await call('tok-ama', 'POST', '/chats/c1/reply', { message: 'Hello, this is Ama' });
    assert.equal(reply.status, 200);
    assert.ok(sent.some(m => /Ama/.test(m.text)));
    assert.equal(fake.db.messages.filter(m => m.sender === 'owner').length, 1);
    assert.equal((await call('tok-ama', 'POST', '/chats/c1/handback')).body.status, 'bot');
    assert.equal(fake.db.conversations[0].status, 'bot');
});

test('bookings: own bookings only; cancelling tells the customer', async () => {
    assert.equal((await call('tok-ama', 'GET', '/bookings')).body.bookings.length, 0);
    assert.equal((await call('tok-kofi', 'GET', '/bookings')).body.bookings.length, 1);
    assert.equal((await call('tok-ama', 'POST', '/bookings/k1/status', { status: 'cancelled' })).status, 404);
    const r = await call('tok-kofi', 'POST', '/bookings/k1/status', { status: 'cancelled' });
    assert.equal(r.body.notified, true);
    assert.equal(fake.db.bookings[0].status, 'cancelled');
    assert.equal((await call('tok-kofi', 'POST', '/bookings/k1/status', { status: 'gone' })).status, 400);
});

test('FAQs: create, edit, delete; never on another shop', async () => {
    const made = await call('tok-ama', 'POST', '/faqs', { question: 'Do you deliver?', answer: 'Yes, in Adum.', business_name: 'Kofi Pharmacy' });
    assert.equal(made.body.faq.business_name, 'Ama Kitchen', 'business_name from the body is ignored when not owned');
    const id = made.body.faq.id;
    assert.equal((await call('tok-kofi', 'PUT', '/faqs/' + id, { question: 'q', answer: 'a' })).status, 404);
    assert.equal((await call('tok-ama', 'PUT', '/faqs/' + id, { question: 'Do you deliver?', answer: 'Yes, Adum and Asafo.' })).status, 200);
    assert.equal(fake.db.faqs[0].answer, 'Yes, Adum and Asafo.');
    assert.equal((await call('tok-ama', 'DELETE', '/faqs/' + id)).status, 200);
    assert.equal(fake.db.faqs.length, 0);
});

test('money: summary from paid orders and expenses; sales cannot be deleted', async () => {
    await call('tok-ama', 'POST', '/money/expense', { amount: 30, category: 'gas', description: 'refill' });
    const m = await call('tok-ama', 'GET', '/money?period=today');
    assert.deepEqual(m.body.summary, { orders: 2, paid_or_delivered: 1, sales: 100, expenses: 30, fees: 2, profit: 68 });
    assert.equal((await call('tok-ama', 'DELETE', '/money/l1')).status, 400);
    assert.equal((await call('tok-kofi', 'GET', '/money')).body.summary.sales, 0);
    assert.equal((await call('tok-ama', 'POST', '/money/expense', { amount: -5 })).status, 400);
});

test('assistant settings: switch engine and set the owner number, but not the plan', async () => {
    const s = await call('tok-ama', 'GET', '/assistant');
    assert.equal(s.body.businesses[0].name, 'Ama Kitchen');
    assert.ok(s.body.industries.some(i => i.id === 'pharmacy'));
    const r = await call('tok-ama', 'POST', '/assistant', { ai_engine: 'legacy', owner_phone: '024 111 2222', plan: 'growth' });
    assert.deepEqual(r.body.updated, ['ai_engine', 'owner_phone']);
    assert.equal(fake.db.businesses[0].plan, 'business');
    assert.equal((await call('tok-ama', 'POST', '/assistant', { owner_phone: '12' })).status, 400);
});

test('no token: 401', async () => {
    assert.equal((await call('nope', 'GET', '/chats')).status, 401);
});
