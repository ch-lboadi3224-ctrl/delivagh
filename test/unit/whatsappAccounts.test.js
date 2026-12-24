// Shops on their own WhatsApp number: connecting through Embedded Signup, the
// key kept encrypted, messages sent from the right number, owner replies typed
// in the WhatsApp Business app shown in Chats, and disconnecting.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');

Object.assign(process.env, {
    SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
    META_ACCESS_TOKEN: 'shared-token', META_PHONE_NUMBER_ID: '1000', NODE_ENV: 'test',
});
const ES_ENV = { META_APP_ID: 'app1', META_APP_SECRET: 'secret1', META_ES_CONFIG_ID: 'cfg1', WA_TOKEN_KEY: 'k'.repeat(40) };

const express = require('express');
const axios = require('axios');
const { createFakeSupabase } = require('../support/fakeSupabase');
const { sendWhatsApp, withSender } = require('../../services/whatsappSend');
const accounts = require('../../services/whatsappAccounts');
const { open } = require('../../services/secretBox');

const users = { 'tok-ama': { id: 'u-ama', email: 'ama@test' }, 'tok-esi': { id: 'u-esi', email: 'esi@test' } };
const seed = () => ({
    businesses: [
        { id: 'b1', name: 'Ama Kitchen', user_id: 'u-ama', status: 'active', ai_engine: 'agent', owner_phone: '0244000001' },
        { id: 'b2', name: 'Esi Salon', user_id: 'u-esi', status: 'pending', ai_engine: 'agent' },
    ],
    whatsapp_accounts: [],
    conversations: [], messages: [],
});

const nodeFetch = globalThis.fetch;
let fake, server, base, graph, isOnBizApp;
before(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/vendor', require('../../routes/vendorApi'));
    await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}/api/vendor`;
});
after(() => server.close());
beforeEach(() => {
    Object.assign(process.env, ES_ENV);
    accounts.forget();
    fake = createFakeSupabase(seed(), { users });
    fake.install(nodeFetch);
    graph = [];
    isOnBizApp = true;
    // Fake Meta Graph API
    axios.defaults.adapter = async config => {
        const url = new URL(config.url);
        const body = typeof config.data === 'string' ? JSON.parse(config.data || '{}') : config.data;
        graph.push({ method: config.method.toUpperCase(), path: url.pathname, params: config.params, auth: config.headers?.Authorization, body });
        const ok = data => ({ data, status: 200, statusText: 'OK', headers: {}, config, request: {} });
        if (url.pathname.endsWith('/oauth/access_token')) return ok({ access_token: 'shop-token', token_type: 'bearer' });
        if (url.pathname.endsWith('/subscribed_apps')) return ok({ success: true });
        if (url.pathname.endsWith('/register')) return ok({ success: true });
        if (url.pathname.endsWith('/messages')) return ok({ messages: [{ id: 'wamid.x' }] });
        if (/\/\d+$/.test(url.pathname)) return ok({ display_phone_number: '+233 24 400 0001', verified_name: 'Ama Kitchen', is_on_biz_app: isOnBizApp, platform_type: 'CLOUD_API' });
        throw new Error('unexpected Graph call ' + url.pathname);
    };
});

async function call(token, method, path, body) {
    const r = await nodeFetch(base + path, {
        method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
}

const connect = (token = 'tok-ama', extra = {}) =>
    call(token, 'POST', '/whatsapp/connect', { code: 'code1', phone_number_id: '5551', waba_id: '7771', coexistence: true, ...extra });

test('connect: a Business-app number is linked without re-registering, and the key is stored encrypted', async () => {
    const status = await call('tok-ama', 'GET', '/whatsapp');
    assert.equal(status.status, 200);
    assert.equal(status.body.account, null);
    assert.deepEqual(status.body.signup && { app_id: status.body.signup.app_id, config_id: status.body.signup.config_id }, { app_id: 'app1', config_id: 'cfg1' });

    const r = await connect();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.account.display_phone_number, '+233 24 400 0001');
    assert.equal(r.body.account.coexistence, true);

    const paths = graph.map(g => g.method + ' ' + g.path.replace(/^\/v[\d.]+/, ''));
    assert.deepEqual(paths, ['GET /oauth/access_token', 'POST /7771/subscribed_apps', 'GET /5551']);
    assert.equal(graph[0].params.client_secret, 'secret1');

    const row = fake.db.whatsapp_accounts[0];
    assert.equal(row.business_name, 'Ama Kitchen');
    assert.notEqual(row.access_token, 'shop-token', 'never stored in plain text');
    assert.equal(open(row.access_token), 'shop-token');
    assert.equal(fake.db.businesses.find(b => b.id === 'b1').whatsapp_phone_number_id, '5551');

    const after = await call('tok-ama', 'GET', '/whatsapp');
    assert.equal(after.body.account.status, 'connected');
    assert.ok(!JSON.stringify(after.body).includes('shop-token'), 'the key never reaches the dashboard');
});

test('connect: a new number (not on the Business app) is registered with a PIN', async () => {
    isOnBizApp = false;
    // Alerts to the number being connected could never be read
    assert.equal((await connect('tok-ama', { coexistence: false })).status, 409);
    assert.ok(!graph.some(g => g.path.endsWith('/register')));
    fake.db.businesses[0].owner_phone = '0244000009';
    const r = await connect('tok-ama', { coexistence: false });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const reg = graph.find(g => g.path.endsWith('/5551/register'));
    assert.ok(reg, 'register was called');
    assert.match(reg.body.pin, /^\d{6}$/);
    assert.equal(open(fake.db.whatsapp_accounts[0].pin), reg.body.pin);
    assert.equal((await call('tok-ama', 'POST', '/assistant', { owner_phone: '0244000001' })).status, 400);
    assert.equal((await call('tok-ama', 'POST', '/assistant', { owner_phone: '0244000002' })).status, 200);
});

test('connect: refused for a shop that is not approved, and when it is not switched on', async () => {
    assert.equal((await connect('tok-esi')).status, 403);
    delete process.env.META_ES_CONFIG_ID;
    assert.equal((await call('tok-ama', 'GET', '/whatsapp')).body.signup, null);
    assert.equal((await connect()).status, 503);
    assert.equal(graph.length, 0);
});

test('connect: a number already used by another shop is refused', async () => {
    fake.db.whatsapp_accounts.push({ id: 'x', business_name: 'Other Shop', phone_number_id: '5551', status: 'connected' });
    const r = await connect();
    assert.equal(r.status, 409);
});

test('sending: customers hear from the shop number, owners from Delivagh', async () => {
    await connect();
    graph = [];
    await sendWhatsApp('whatsapp:+233241112222', 'Your order is ready', { business: 'Ama Kitchen' });
    await sendWhatsApp('0244000001', 'New order', { shared: true });
    await sendWhatsApp('whatsapp:+233241112222', 'From another shop', { business: 'Esi Salon' });
    const own = await accounts.senderForPhoneNumberId('5551');
    await withSender(own, () => sendWhatsApp('whatsapp:+233241112222', 'Reply to a message the shop number received'));
    assert.deepEqual(graph.map(g => [g.path.replace(/^\/v[\d.]+/, ''), g.auth]), [
        ['/5551/messages', 'Bearer shop-token'],
        ['/1000/messages', 'Bearer shared-token'],
        ['/1000/messages', 'Bearer shared-token'],
        ['/5551/messages', 'Bearer shop-token'],
    ]);
    assert.equal(await accounts.senderForPhoneNumberId('1000'), null, 'the shared number is not a shop number');
});

test('webhook: a reply the owner typed in the Business app shows in Chats and pauses the bot', async () => {
    await connect();
    await accounts.handleAccountWebhook({
        object: 'whatsapp_business_account',
        entry: [{ id: '7771', changes: [{ field: 'smb_message_echoes', value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '233244000001', phone_number_id: '5551' },
            message_echoes: [{ from: '233244000001', to: '233241112222', id: 'wamid.e1', timestamp: '1765000000', type: 'text', text: { body: 'Yes we have waakye today' } }],
        } }] }],
    });
    const conv = fake.db.conversations.find(c => c.customer_phone === 'whatsapp:+233241112222');
    assert.equal(conv.business_name, 'Ama Kitchen');
    assert.equal(conv.status, 'human');
    const msg = fake.db.messages.find(m => m.conversation_id === conv.id);
    assert.equal(msg.sender, 'owner');
    assert.equal(msg.body, 'Yes we have waakye today');
});

test('disconnect: from the dashboard, or when the shop removes Delivagh on WhatsApp', async () => {
    await connect();
    const r = await call('tok-ama', 'POST', '/whatsapp/disconnect');
    assert.equal(r.status, 200);
    assert.equal(fake.db.whatsapp_accounts[0].status, 'disconnected');
    assert.equal(fake.db.whatsapp_accounts[0].access_token, null, 'the key is deleted');
    assert.equal(fake.db.businesses.find(b => b.id === 'b1').whatsapp_phone_number_id, null);
    assert.ok(graph.some(g => g.method === 'DELETE' && g.path.endsWith('/7771/subscribed_apps')));

    await connect();
    await accounts.handleAccountWebhook({ object: 'whatsapp_business_account', entry: [{ id: '7771', changes: [{ field: 'account_update', value: { event: 'PARTNER_REMOVED' } }] }] });
    assert.equal(fake.db.whatsapp_accounts[0].status, 'disconnected');
    assert.equal(await accounts.senderForBusiness('Ama Kitchen'), null);
});
