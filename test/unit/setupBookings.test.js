// Set-up bookings from the website while sign-ups are closed.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

Object.assign(process.env, {
    SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
    META_ACCESS_TOKEN: 'shared-token', META_PHONE_NUMBER_ID: '1000', NODE_ENV: 'test',
});

const axios = require('axios');
const { createFakeSupabase } = require('../support/fakeSupabase');
const runtime = require('../../services/runtime');
const bookings = require('../../services/setupBookings');

const NOW = Date.parse('2026-12-25T19:00:00Z');
const good = { name: 'Esi Quaye', business_name: "Auntie Esi's Kitchen", phone: '+233 24 400 0000', preferred_day: '2026-12-28', preferred_time: 'morning', plan: 'business' };

let fake, sent;
beforeEach(() => {
    process.env.ADMIN_ALERT_PHONE = '0240000001';
    fake = createFakeSupabase({ setup_bookings: [] });
    fake.install();
    sent = [];
    axios.defaults.adapter = async config => {
        sent.push(JSON.parse(config.data));
        return { data: { messages: [{ id: 'w' }] }, status: 200, statusText: 'OK', headers: {}, config, request: {} };
    };
});

test('saves a booking and tells Delivagh on WhatsApp', async () => {
    assert.deepEqual(await bookings.createBooking(good, NOW), { ok: true });
    await runtime.drain();
    const [b] = fake.db.setup_bookings;
    assert.equal(b.phone, '0244000000');
    assert.equal(b.preferred_day, '2026-12-28');
    assert.equal(b.preferred_time, 'morning');
    assert.equal(b.plan, 'business');
    assert.equal(sent.length, 1);
    assert.match(sent[0].text.body, /New set-up booking: Auntie Esi's Kitchen/);
});

test('booking again from the same number changes the open booking', async () => {
    await bookings.createBooking(good, NOW);
    await bookings.createBooking({ ...good, phone: '0244000000', preferred_time: 'evening' }, NOW);
    assert.equal(fake.db.setup_bookings.length, 1);
    assert.equal(fake.db.setup_bookings[0].preferred_time, 'evening');
    await bookings.finishBooking(fake.db.setup_bookings[0].id);
    assert.equal((await bookings.listBookings()).length, 0);
    await bookings.createBooking(good, NOW);
    assert.equal((await bookings.listBookings()).length, 1, 'a new booking after the first was handled');
});

test('refuses missing details; ignores bad optional ones; drops bots', async () => {
    await assert.rejects(bookings.createBooking({ ...good, name: ' ' }, NOW), { status: 400 });
    await assert.rejects(bookings.createBooking({ ...good, business_name: '' }, NOW), { status: 400 });
    await assert.rejects(bookings.createBooking({ ...good, phone: '12345' }, NOW), { status: 400 });
    await assert.rejects(bookings.createBooking({ ...good, phone: { a: 1 } }, NOW), { status: 400 });
    await assert.rejects(bookings.createBooking(undefined, NOW), { status: 400 });
    await bookings.createBooking({ ...good, website: 'http://spam' }, NOW);
    assert.equal(fake.db.setup_bookings.length, 0);
    await bookings.createBooking({ ...good, preferred_day: '2026-02-31', preferred_time: 'midnight', plan: 'free' }, NOW);
    const b = fake.db.setup_bookings[0];
    assert.deepEqual([b.preferred_day, b.preferred_time, b.plan], [null, null, null]);
    assert.equal(bookings.bookingDay('2026-12-25', NOW), '2026-12-25');
    assert.equal(bookings.bookingDay('2026-12-24', NOW), null);
    assert.equal(bookings.bookingDay('2028-01-01', NOW), null);
});

test('a booking is still saved when the WhatsApp alert fails or is off', async () => {
    axios.defaults.adapter = async () => { throw new Error('down'); };
    await bookings.createBooking(good, NOW);
    delete process.env.ADMIN_ALERT_PHONE;
    await bookings.createBooking({ ...good, phone: '0200000000' }, NOW);
    await runtime.drain();
    assert.equal(fake.db.setup_bookings.length, 2);
});

test('only an existing booking can be marked done', async () => {
    await assert.rejects(bookings.finishBooking('x'), { status: 404 });
    await assert.rejects(bookings.finishBooking('00000000-0000-4000-8000-000000000999'), { status: 404 });
});
