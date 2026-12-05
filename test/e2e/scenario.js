// Scripted end-to-end scenario, run identically against old and new code.
const crypto = require('crypto');

const A = '233200000001'; // new customer, delivery + pay on delivery
const B = '233240000002'; // returning customer, pickup + MoMo (MTN prefix)
const C = '233200000003'; // edge cases
const D = '233200000004'; // seeded mid-registration at checkout (calculateCartTotal bug path)
const E = '233200000005'; // new customer whose session insert fails (insertError path)
const F = '233200000006'; // AI / free text
const G = '233200000007'; // rapid burst

const wa = n => 'whatsapp:+' + n;

function encryptFlow(publicKey, payload) {
  const aesKey = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-128-gcm', aesKey, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  const encKey = crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aesKey);
  return { aesKey, iv, body: { encrypted_flow_data: data.toString('base64'), encrypted_aes_key: encKey.toString('base64'), initial_vector: iv.toString('base64') } };
}
function decryptFlow(aesKey, iv, b64) {
  const flipped = Buffer.from(iv.map(x => ~x & 0xff));
  const buf = Buffer.from(b64, 'base64');
  const d = crypto.createDecipheriv('aes-128-gcm', aesKey, flipped);
  d.setAuthTag(buf.subarray(-16));
  return Buffer.concat([d.update(buf.subarray(0, -16)), d.final()]).toString('utf8');
}
function koraSign(data) {
  return crypto.createHmac('sha256', 'kora-secret').update(JSON.stringify(data)).digest('hex');
}

module.exports = {
  seed: {
    registered_businesses: [
      { id: 'b1', business_name: 'Mama Kitchen', phone: '233500000001', active: true },
      { id: 'b2', business_name: 'Kofi Grill', phone: '233500000002', active: true },
    ],
    businesses: [
      { id: 'b1', name: 'Mama Kitchen', business_name: 'Mama Kitchen', user_id: 'vendor-1', status: 'approved', phone: '233500000001', accepts_momo: true, accepts_cash: true, delivery_fee: 5, bot_name: 'Ama', bot_greeting: 'Welcome!' },
      { id: 'b2', name: 'Kofi Grill', business_name: 'Kofi Grill', user_id: 'vendor-2', status: 'approved', phone: '233500000002', accepts_momo: true, accepts_cash: true, delivery_fee: 0 },
    ],
    menus: [
      { id: 'm1', business_name: 'Mama Kitchen', item_name: 'Jollof Rice', item_price: 30, item_description: 'Spicy', available: true },
      { id: 'm2', business_name: 'Mama Kitchen', item_name: 'Waakye', item_price: 25, item_description: '', available: true },
      { id: 'm3', business_name: 'Kofi Grill', item_name: 'Kebab', item_price: 15, item_description: '', available: true },
    ],
    business_settings: [],
    bot_settings: [],
    customers: [
      { id: 'c-b', phone: wa(B), full_name: 'Kwame Boateng', first_name: 'Kwame', email: 'k@test.com', registered_at: '2026-01-01T00:00:00.000Z' },
      { id: 'c-d', phone: wa(D), full_name: 'Old Name', first_name: 'Old' },
    ],
    customer_sessions: [
      { id: 's-d', customer_phone: wa(D), selected_business: 'Mama Kitchen', phase: 'registration_name', pre_registration_phase: 'checkout_confirm', cart: [{ item_name: 'Waakye', item_price: 25, quantity: 1 }], updated_at: new Date().toISOString() },
    ],
    orders: [],
    carts: [],
    conversation_history: [],
    processed_messages: [],
  },
  users: {
    'vendor-token': { id: 'vendor-1', email: 'v@test', aud: 'authenticated', role: 'authenticated' },
    'other-vendor-token': { id: 'vendor-2', email: 'o@test', aud: 'authenticated', role: 'authenticated' },
  },
  aiReply: JSON.stringify({ action: 'answer', reply: 'Sure, how can I help?' }),
  async run(t) {
    const vendor = { headers: { authorization: 'Bearer vendor-token' } };
    const other = { headers: { authorization: 'Bearer other-vendor-token' } };
    const admin = { headers: { 'x-admin-key': 'admin-key' } };

    t.note('A: new customer, full delivery order, pay on delivery');
    await t.text(A, 'hi');
    await t.choose(A, /Mama Kitchen/);
    await t.choose(A, /Jollof/);
    await t.text(A, '2');
    await t.choose(A, /no thanks/i);
    await t.text(A, 'menu');
    await t.choose(A, /Waakye/);
    await t.text(A, '1');
    await t.choose(A, /add note/i);
    await t.text(A, 'less pepper please');
    await t.text(A, 'checkout');
    await t.raw(A, { type: 'interactive', interactive: { type: 'nfm_reply', nfm_reply: { name: 'flow', response_json: JSON.stringify({ full_name: 'Ama Mensah', email: 'ama@test.com', flow_token: 'tok' }) } } });
    await t.choose(A, /yes|checkout|confirm/i);
    await t.choose(A, /delivery/i);
    await t.text(A, '12 Oxford Street, Osu');
    await t.choose(A, /pay on delivery|cash/i);
    await t.choose(A, /same as whatsapp/i);
    await t.choose(A, /yes|confirm|place/i);
    await t.text(A, 'hi');

    t.note('Vendor status updates on A order');
    const orderA = t.db.orders[0];
    if (orderA) {
      const notify = status => ({ json: { customerPhone: orderA.customer_phone, orderId: orderA.id, status, deliveryType: 'delivery' } });
      await t.call('notify without token', 'POST', '/whatsapp/notify', notify('accepted'));
      await t.call('notify as wrong vendor', 'POST', '/whatsapp/notify', { ...notify('accepted'), ...other });
      for (const s of ['confirmed', 'preparing', 'ready', 'delivered']) {
        // The dashboard writes the status to Supabase itself, then calls /notify.
        orderA.status = s;
        await t.call('notify ' + s, 'POST', '/whatsapp/notify', { ...notify(s), ...vendor });
      }
    } else t.note('NO ORDER CREATED FOR A');

    t.note('A again: returning customer after a delivered order');
    await t.text(A, 'hi');
    await t.choose(A, /Mama Kitchen/);
    await t.choose(A, /yes, same order/i);
    await t.choose(A, /yes|checkout|confirm/i);
    await t.choose(A, /pickup/i);
    await t.choose(A, /pay on|cash/i);
    await t.choose(A, /same as whatsapp/i);
    await t.choose(A, /cancel order/i);
    await t.choose(A, /yes|confirm|cancel/i);

    t.note('B: returning customer, pickup, MoMo via Kora');
    await t.text(B, 'hi');
    await t.choose(B, /Kofi Grill/);
    await t.text(B, 'menu');
    await t.choose(B, /Kebab/);
    await t.text(B, '3');
    await t.choose(B, /no thanks/i);
    await t.text(B, 'checkout');
    await t.choose(B, /yes|checkout|confirm/i);
    await t.choose(B, /pickup/i);
    await t.choose(B, /momo/i);
    await t.choose(B, /same|whatsapp/i);
    await t.choose(B, /same|whatsapp/i);

    t.note('Vendor confirms B order, customer accepts MoMo prompt');
    const orderB = t.db.orders.find(o => String(o.customer_phone).includes(B));
    if (orderB) {
      await t.call('notify confirmed (momo)', 'POST', '/whatsapp/notify', { json: { customerPhone: orderB.customer_phone, orderId: orderB.id, status: 'confirmed', deliveryType: 'pickup' }, ...other });
      await t.choose(B, /yes, send prompt/i);
      await t.text(B, '1234');
    }

    t.note('Kora webhooks on B order');
    if (orderB) {
      const data = { reference: 'DELIVAGH-' + orderB.id, amount: 45, status: 'success' };
      await t.call('kora bad signature', 'POST', '/kora/webhook', { json: { event: 'charge.success', data }, headers: { 'x-korapay-signature': 'bad' } });
      await t.call('kora charge.failed', 'POST', '/kora/webhook', { json: { event: 'charge.failed', data }, headers: { 'x-korapay-signature': koraSign(data) } });
      await t.call('kora charge.success', 'POST', '/kora/webhook', { json: { event: 'charge.success', data }, headers: { 'x-korapay-signature': koraSign(data) } });
    } else t.note('NO ORDER CREATED FOR B');

    t.note('C: edge cases');
    await t.duplicate(C, 'hi');
    await t.choose(C, /Mama Kitchen/);
    await t.choose(C, /Jollof/);
    await t.text(C, 'abc');
    await t.text(C, '0');
    await t.text(C, '1');
    await t.choose(C, /no thanks/i);
    await t.text(C, 'cancel');
    await t.text(C, 'hi');

    t.note('D: returning from registration at checkout (old code crashed here)');
    await t.raw(D, { type: 'interactive', interactive: { type: 'nfm_reply', nfm_reply: { name: 'flow', response_json: JSON.stringify({ full_name: 'Dede Owusu', email: 'd@test.com', flow_token: 'tok' }) } } });

    t.note('E: new customer, session insert fails (old code showed menu anyway)');
    await t.text(E, 'hi');
    t.failInsertsTo('customer_sessions');
    await t.choose(E, /Mama Kitchen/);
    t.clearFailures();

    t.note('F: free text goes to AI');
    await t.text(F, 'hi');
    await t.choose(F, /Kofi Grill/);
    await t.text(F, 'do you deliver to Tema?');
    await t.text(F, 'what is cheapest?');

    t.note('G: rapid burst of messages keeps order');
    await t.text(G, 'hi');
    await t.choose(G, /Mama Kitchen/);
    await t.burst(G, ['menu', 'checkout', 'menu']);

    t.note('Encrypted WhatsApp Flow endpoint');
    for (const payload of [{ action: 'ping', version: '3.0' }, { action: 'INIT', flow_token: 'tok-1' }, { action: 'data_exchange', flow_token: 'tok-2', data: { full_name: 'X' } }]) {
      const enc = encryptFlow(t.publicKey, payload);
      const r = await t.http('POST', '/whatsapp/webhook/flow', { json: enc.body });
      let plain = 'status ' + r.status;
      try { plain = decryptFlow(enc.aesKey, enc.iv, r.body); } catch (e) { plain = 'DECRYPT FAILED ' + r.status + ' ' + e.message; }
      t.log.push({ kind: 'api', call: 'flow ' + payload.action, status: r.status, body: plain });
    }
    await t.call('flow garbage', 'POST', '/whatsapp/webhook/flow', { json: { encrypted_flow_data: 'AAAA', encrypted_aes_key: 'AAAA', initial_vector: 'AAAA' } });

    t.note('Other HTTP surface');
    await t.call('root', 'GET', '/');
    await t.call('health', 'GET', '/whatsapp/health');
    await t.call('verify ok', 'GET', '/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=42');
    await t.call('verify bad', 'GET', '/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=42');
    await t.call('broadcast no auth', 'POST', '/whatsapp/broadcast', { json: { message: 'x' } });
    await t.call('broadcast', 'POST', '/whatsapp/broadcast', { json: { message: 'Promo today' }, ...vendor });
    await t.call('settings no auth', 'POST', '/whatsapp/settings', { json: { businessName: 'Kofi Grill' } });
    await t.call('settings', 'POST', '/whatsapp/settings', { json: { businessName: 'Kofi Grill', is_open: true, auto_accept: false }, ...admin });
    await t.call('admin approve no auth', 'POST', '/admin/approve', { json: { businessId: 'b1' } });
    await t.call('admin approve', 'POST', '/admin/approve', { json: { businessId: 'b2', id: 'b2' }, ...admin });
    await t.call('resync', 'POST', '/whatsapp/resync-businesses', { json: {}, ...admin });

    t.note('Dashboard API: vendor order actions and admin data');
    const firstA = t.db.orders.find(o => String(o.customer_phone).includes(A));
    await t.call('vendor orders no token', 'GET', '/api/vendor/orders');
    const own = await t.call('vendor orders', 'GET', '/api/vendor/orders', vendor);
    t.note('vendor sees only own orders: ' + JSON.parse(own.body).orders.every(o => o.business_name === 'Mama Kitchen'));
    if (firstA) {
      await t.call('status as wrong vendor', 'POST', `/api/vendor/orders/${firstA.id}/status`, { json: { status: 'rejected' }, ...other });
      await t.call('status invalid', 'POST', `/api/vendor/orders/${firstA.id}/status`, { json: { status: 'paid' }, ...vendor });
      await t.call('status ready', 'POST', `/api/vendor/orders/${firstA.id}/status`, { json: { status: 'ready' }, ...vendor });
      await t.call('paid as wrong vendor', 'POST', `/api/vendor/orders/${firstA.id}/paid`, other);
      await t.call('paid', 'POST', `/api/vendor/orders/${firstA.id}/paid`, vendor);
      await t.call('paid again', 'POST', `/api/vendor/orders/${firstA.id}/paid`, vendor);
      t.note('pay-on-delivery button for another customer order');
      await t.raw(C, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'ai_btn_1_pay_on_delivery_' + firstA.id, title: 'Pay on delivery' } } });
    }
    await t.call('admin overview no key', 'GET', '/admin/overview');
    const ov = await t.call('admin overview', 'GET', '/admin/overview', admin);
    t.note('admin overview counts: ' + (r => [r.businesses.length, r.orders.length, r.customers.length].join('/'))(JSON.parse(ov.body)));
    await t.call('admin webhook logs', 'GET', '/admin/webhook-logs?limit=1', admin);
    await t.call('admin db health', 'GET', '/admin/db-health', admin);
    await t.call('admin bot settings no key', 'POST', '/admin/bot-settings', { json: { bot_active: false } });
    await t.call('admin bot settings', 'POST', '/admin/bot-settings', { json: { bot_active: true, offline_message: 'Back soon' }, ...admin });
    await t.call('admin commission', 'POST', '/admin/commission', { json: { id: 'b1', commission_type: 'percent', commission_value: 2 }, ...admin });
    await t.call('name taken', 'GET', '/api/public/business-available?name=Mama%20Kitchen&phone=0200000000');
  },
};
