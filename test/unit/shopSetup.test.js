// A newly approved shop: smart assistant, alert number, opening hours.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

Object.assign(process.env, {
    SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', NODE_ENV: 'test',
});
const { createFakeSupabase } = require('../support/fakeSupabase');
const { newShopFields, ensureSettings } = require('../../services/shopSetup');
const { isBusinessOpen } = require('../../services/orderHandler');

let fake;
beforeEach(() => { fake = createFakeSupabase({ business_settings: [] }); fake.install(); });

test('a shop waiting for approval starts on the smart assistant with its phone for alerts', () => {
    assert.deepEqual(newShopFields({ status: 'pending', phone: '024 111 2222' }), { ai_engine: 'agent', owner_phone: '233241112222' });
});

test('a shop that was live before keeps its bot and its alert number', () => {
    assert.deepEqual(newShopFields({ status: 'suspended', phone: '0241112222', owner_phone: '0209998888' }), {});
});

test('opening hours are added once and never overwritten', async () => {
    await ensureSettings('Ama Kitchen');
    assert.equal(fake.db.business_settings.length, 1);
    Object.assign(fake.db.business_settings[0], { is_open: false, open_time: '10:00' });
    await ensureSettings('Ama Kitchen');
    assert.equal(fake.db.business_settings.length, 1);
    assert.equal(fake.db.business_settings[0].open_time, '10:00');
    assert.equal(fake.db.business_settings[0].is_open, false);
});

test('a shop with no settings row counts as open; one switched off is closed', () => {
    assert.equal(isBusinessOpen({}), true);
    assert.equal(isBusinessOpen({ is_open: false }), false);
});
