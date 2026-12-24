// Monthly plan limits: what is counted, and one warning at 80% and one at 100%.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

Object.assign(process.env, {
    SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', GROQ_API_KEY: 'x',
    META_ACCESS_TOKEN: 'shared-token', META_PHONE_NUMBER_ID: '1000', NODE_ENV: 'test', ANTHROPIC_API_KEY: 'x',
});
const axios = require('axios');
const { createFakeSupabase } = require('../support/fakeSupabase');
const { usageByShop, runLimitWarnings, runLimitWarningsTick, planMonth, levelReached } = require('../../services/planLimits');

const NOW = Date.parse('2026-12-24T12:00:00Z');
let fake, sent, refuse;
beforeEach(() => {
    fake = createFakeSupabase({
        businesses: [
            { id: 'b1', name: 'Glow', status: 'active', plan: 'starter', owner_phone: '0209998888', owner_last_seen_at: new Date(NOW).toISOString(), created_at: '2026-10-01T09:00:00' },
            { id: 'b2', name: 'Other', status: 'active', plan: 'starter', owner_phone: '0207776666', created_at: '2026-08-31T09:00:00' },
        ],
        plans: [
            { id: 'starter', name: 'Starter', order_limit: 50, reply_limit: 500 },
            { id: 'business', name: 'Business', order_limit: 120, reply_limit: 1000 },
        ],
        registered_businesses: [{ business_name: 'Glow', created_at: '2026-10-05T09:00:00' }], // approved later than it signed up
        orders: [], messages: [], plan_limit_alerts: [],
    });
    fake.install();
    sent = []; refuse = false;
    axios.defaults.adapter = async config => {
        if (refuse) throw new Error('refused');
        const body = JSON.parse(config.data);
        sent.push({ to: body.to, type: body.type, text: body.text?.body || '', template: body.template });
        return { data: { messages: [{ id: 'w' }] }, status: 200, statusText: 'OK', headers: {}, config, request: {} };
    };
});
const add = (table, n, row, at = '2026-12-10T10:00:00.000Z') => { for (let i = 0; i < n; i++) fake.db[table].push({ business_name: 'Glow', created_at: at, ...row }); };

test('counts from the day of the month the shop was approved, without cancelled orders or the owner\'s own messages', async () => {
    add('orders', 3, { status: 'pending' });
    add('orders', 2, { status: 'cancelled' });
    add('orders', 4, { status: 'delivered' }, '2026-12-04T23:59:00.000Z');
    add('messages', 5, { sender: 'bot' });
    add('messages', 6, { sender: 'customer' });
    add('messages', 7, { sender: 'owner' });
    assert.deepEqual(await usageByShop(NOW), {
        Glow: { orders: 3, replies: 5, starts_on: '2026-12-05', resets_on: '2027-01-05' },
        Other: { orders: 0, replies: 0, starts_on: '2026-11-30', resets_on: '2026-12-31' },
    });
});

test('plan months: the start day itself, year ends, and shops that joined on the 31st', () => {
    const month = (start, day) => Object.values(planMonth(start, Date.parse(day + 'T12:00:00Z'))).join(' ');
    assert.equal(month('2026-07-02', '2026-12-24'), '2026-12-02 2027-01-02');
    assert.equal(month('2026-07-02', '2027-01-01'), '2026-12-02 2027-01-02');
    assert.equal(month('2026-07-02', '2027-01-02'), '2027-01-02 2027-02-02');
    assert.equal(month('2026-01-31', '2026-02-27'), '2026-01-31 2026-02-28');
    assert.equal(month('2026-01-31', '2026-02-28'), '2026-02-28 2026-03-31');
    assert.equal(month('2026-01-31', '2026-03-31'), '2026-03-31 2026-04-30');
    assert.equal(month('2026-12-24', '2026-12-24'), '2026-12-24 2027-01-24');
});

test('levels: 80 and 100 percent, and a plan without a limit never warns', () => {
    assert.deepEqual([39, 40, 49, 50, 60].map(n => levelReached(n, 50)), [null, 80, 80, 100, 100]);
    assert.equal(levelReached(9999, null), null);
});

test('the owner is warned once at 80% and once at 100%', async () => {
    add('orders', 39, { status: 'pending' });
    await runLimitWarnings(NOW);
    assert.equal(sent.length, 0);
    add('orders', 1, { status: 'pending' });
    await runLimitWarnings(NOW); await runLimitWarnings(NOW);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, '233209998888');
    assert.match(sent[0].text, /40 of the 50 orders.*starts again on 5 January/);
    assert.equal(fake.db.plan_limit_alerts[0].month, '2026-12-05');
    add('orders', 10, { status: 'pending' });
    await runLimitWarnings(NOW); await runLimitWarnings(NOW);
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /used all 50 orders.*no customer is cut off/s);
});

test('a chat-only shop is warned about assistant replies', async () => {
    add('messages', 400, { sender: 'bot' });
    await runLimitWarnings(NOW);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /400 of the 500 assistant replies/);
});

test('after moving to a bigger plan the owner is warned again near the new limit', async () => {
    add('orders', 50, { status: 'pending' });
    await runLimitWarnings(NOW);
    fake.db.businesses[0].plan = 'business';
    await runLimitWarnings(NOW);
    assert.equal(sent.length, 1, '50 of 120 is no warning');
    add('orders', 46, { status: 'pending' });
    await runLimitWarnings(NOW);
    assert.match(sent[1].text, /96 of the 120 orders/);
});

test('outside 24 hours the template is used, and a failed send is tried again', async () => {
    fake.db.businesses[0].owner_last_seen_at = '2026-12-01T00:00:00.000Z';
    add('orders', 50, { status: 'pending' });
    refuse = true;
    assert.equal(await runLimitWarnings(NOW), 0);
    refuse = false;
    assert.equal(await runLimitWarnings(NOW), 1);
    assert.equal(sent[0].template.name, 'owner_plan_limit_reached');
    assert.deepEqual(sent[0].template.components[0].parameters.map(p => p.text), ['Glow', '50 of 50', 'orders', 'Starter']);
});

test('a new plan month starts from zero, and warns again when it fills up', async () => {
    add('orders', 40, { status: 'pending' });
    await runLimitWarnings(NOW);
    const next = Date.parse('2027-01-05T12:00:00Z');
    fake.db.businesses[0].owner_last_seen_at = new Date(next).toISOString();
    await runLimitWarnings(next);
    assert.equal(sent.length, 1);
    add('orders', 40, { status: 'pending' }, '2027-01-05T10:00:00.000Z');
    await runLimitWarnings(next);
    assert.equal(sent.length, 2);
});

test('the two-minute timer counts once every ten minutes', async () => {
    add('orders', 50, { status: 'pending' });
    assert.equal(await runLimitWarningsTick(NOW + 4 * 60000), 0);
    assert.equal(await runLimitWarningsTick(NOW + 10 * 60000), 1);
});
