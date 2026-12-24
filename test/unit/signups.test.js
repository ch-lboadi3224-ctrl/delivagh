// Sign-ups with no shop yet: listed for the admin, approved in one step, and
// announced to Delivagh on WhatsApp once each.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

Object.assign(process.env, {
    SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
    META_ACCESS_TOKEN: 'shared-token', META_PHONE_NUMBER_ID: '1000', NODE_ENV: 'test',
});

const axios = require('axios');
const { createFakeSupabase } = require('../support/fakeSupabase');
const signups = require('../../services/signups');

const NOW = Date.parse('2026-12-07T12:00:00Z');
const user = (id, extra = {}) => ({ id, aud: 'authenticated', email: id + '@test', created_at: '2026-12-07T11:00:00Z', app_metadata: { provider: 'email' }, user_metadata: {}, ...extra });

let fake, authUsers, sent;
beforeEach(() => {
    process.env.ADMIN_ALERT_PHONE = '0240000000';
    delete process.env.SIGNUP_ALERT_TEMPLATE;
    delete process.env.SIGNUP_ALERTS_SINCE;
    authUsers = [
        user('00000000-0000-4000-8000-00000000000a', { user_metadata: { pending_business_name: 'Ama Kitchen', pending_business_phone: '0241112222', pending_plan: 'business', pending_industry: 'restaurant' } }),
        user('00000000-0000-4000-8000-00000000000b', { app_metadata: { provider: 'google' } }),
        user('00000000-0000-4000-8000-00000000000c', { email_confirmed_at: '2026-12-07T11:05:00Z' }),
        user('00000000-0000-4000-8000-00000000000d', { created_at: '2026-11-01T10:00:00Z' }),
    ];
    fake = createFakeSupabase({
        businesses: [{ id: 'b1', name: 'Kofi Pharmacy', phone: '0243334444', user_id: '00000000-0000-4000-8000-00000000000c', status: 'pending', plan: 'starter' }],
        plans: [{ id: 'business', modules: { sales: true, support: true, bookings: true } }],
        registered_businesses: [],
        business_settings: [],
    });
    // Supabase Auth admin API on top of the fake database
    const authAdmin = async (input, init = {}) => {
        const u = new URL(typeof input === 'string' ? input : input.url);
        const method = (init.method || 'GET').toUpperCase();
        const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
        const m = u.pathname.match(/^\/auth\/v1\/admin\/users(?:\/([\w-]+))?$/);
        if (!m) throw new Error('unexpected ' + u.pathname);
        if (!m[1]) return json({ users: authUsers, aud: 'authenticated' });
        const found = authUsers.find(x => x.id === m[1]);
        if (!found) return json({ msg: 'User not found' }, 404);
        if (method === 'GET') return json(found);
        if (method === 'DELETE') { authUsers = authUsers.filter(x => x !== found); return json({}); }
        const body = JSON.parse(init.body || '{}');
        if (body.email_confirm) found.email_confirmed_at = new Date(NOW).toISOString();
        if (body.user_metadata) found.user_metadata = body.user_metadata;
        if (body.app_metadata) found.app_metadata = body.app_metadata;
        return json(found);
    };
    fake.install();
    const inner = globalThis.fetch;
    globalThis.fetch = (input, init) => (String(typeof input === 'string' ? input : input.url).includes('/auth/v1/admin/') ? authAdmin(input, init) : inner(input, init));
    sent = [];
    axios.defaults.adapter = async config => {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        sent.push({ to: body.to, type: body.type, text: body.text?.body, template: body.template?.name });
        return { data: { messages: [{ id: 'w' }] }, status: 200, statusText: 'OK', headers: {}, config, request: {} };
    };
});

test('admin list: logins without a shop, newest first, with what they typed', async () => {
    const list = await signups.listUnfinishedSignups();
    assert.deepEqual(list.map(s => s.id).sort(), ['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-00000000000d']);
    const ama = list.find(s => s.id === '00000000-0000-4000-8000-00000000000a');
    assert.equal(ama.business_name, 'Ama Kitchen');
    assert.equal(ama.plan, 'business');
    assert.equal(ama.email_confirmed, false);
    assert.equal(list.find(s => s.id === '00000000-0000-4000-8000-00000000000b').provider, 'google');
});

test('approve: confirms the email and creates the shop, live, with its plan', async () => {
    const r = await signups.approveSignup('00000000-0000-4000-8000-00000000000a');
    assert.equal(r.shop.name, 'Ama Kitchen');
    const shop = fake.db.businesses.find(b => b.user_id === '00000000-0000-4000-8000-00000000000a');
    assert.equal(shop.status, 'active');
    assert.equal(shop.plan, 'business');
    assert.deepEqual(shop.modules, { sales: true, support: true, bookings: true });
    assert.equal(shop.ai_engine, 'agent');
    assert.equal(shop.owner_phone, '233241112222');
    assert.equal(fake.db.business_settings[0].business_name, 'Ama Kitchen');
    assert.equal(fake.db.business_settings[0].open_time, '08:00');
    assert.ok(authUsers.find(u => u.id === '00000000-0000-4000-8000-00000000000a').email_confirmed_at);
    assert.equal(authUsers.find(u => u.id === '00000000-0000-4000-8000-00000000000a').user_metadata.pending_business_name, undefined);
    assert.equal(fake.db.registered_businesses[0].business_name, 'Ama Kitchen');

    // No shop details (Google sign-up that stopped early): only the email is confirmed.
    const g = await signups.approveSignup('00000000-0000-4000-8000-00000000000b');
    assert.equal(g.shop, null);
    await assert.rejects(signups.approveSignup('00000000-0000-4000-8000-00000000000c'), /already has a shop/);
});

test('approve: refused when another shop has the same name', async () => {
    fake.db.businesses.push({ id: 'b2', name: 'Ama Kitchen', user_id: 'x', status: 'active' });
    await assert.rejects(signups.approveSignup('00000000-0000-4000-8000-00000000000a'), /same|already uses this name/);
});

test('delete: removes a login, but never one that owns a shop', async () => {
    await signups.deleteSignup('00000000-0000-4000-8000-00000000000b');
    assert.ok(!authUsers.some(u => u.id === '00000000-0000-4000-8000-00000000000b'));
    await assert.rejects(signups.deleteSignup('00000000-0000-4000-8000-00000000000c'), /has a shop/);
});

test('alerts: each new sign-up once, old ones skipped, pending shops flagged', async () => {
    const n = await signups.runSignupAlerts(NOW);
    assert.equal(n, 3, JSON.stringify(sent));
    assert.ok(sent.every(m => m.to === '0240000000'.replace(/\D/g, '')));
    assert.ok(sent.some(m => /Ama Kitchen/.test(m.text) && /Email not confirmed/.test(m.text)));
    assert.ok(sent.some(m => /Kofi Pharmacy/.test(m.text) && /Waiting for your approval/.test(m.text)));
    assert.ok(!sent.some(m => /0000000d@/.test(m.text)), 'sign-ups from before are not replayed');
    assert.ok(authUsers.find(u => u.id === '00000000-0000-4000-8000-00000000000d').app_metadata.signup_alerted_at, 'but they are marked');

    sent = [];
    assert.equal(await signups.runSignupAlerts(NOW + 120000), 0, 'nothing twice');

    // Ama finishes sign-up later: her shop now waits for approval -> one more alert
    fake.db.businesses.push({ id: 'b3', name: 'Ama Kitchen', phone: '0241112222', user_id: '00000000-0000-4000-8000-00000000000a', status: 'pending' });
    assert.equal(await signups.runSignupAlerts(NOW + 240000), 1);
    assert.match(sent[0].text, /Ama Kitchen is waiting for your approval/);
});

test('alerts: off without ADMIN_ALERT_PHONE; template used when the plain message is refused', async () => {
    delete process.env.ADMIN_ALERT_PHONE;
    assert.equal(await signups.runSignupAlerts(NOW), 0);

    process.env.ADMIN_ALERT_PHONE = '0240000000';
    process.env.SIGNUP_ALERT_TEMPLATE = 'new_signup';
    axios.defaults.adapter = async config => {
        const body = JSON.parse(config.data);
        if (body.type === 'text') throw Object.assign(new Error('400'), { response: { status: 400, data: { error: { message: 'Re-engagement message' } } } });
        sent.push({ template: body.template.name, param: body.template.components[0].parameters[0].text });
        return { data: {}, status: 200, statusText: 'OK', headers: {}, config, request: {} };
    };
    assert.equal(await signups.runSignupAlerts(NOW), 3);
    assert.ok(sent.every(m => m.template === 'new_signup' && !m.param.includes('\n')));
});
