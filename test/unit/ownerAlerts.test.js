// Owner alerts: templates outside WhatsApp's 24 hours, no loop with a shop's own
// number, and the assistant helping again when the owner has not replied for an hour.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

Object.assign(process.env, {
    SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', GROQ_API_KEY: 'x',
    META_ACCESS_TOKEN: 'shared-token', META_PHONE_NUMBER_ID: '1000', NODE_ENV: 'test', ANTHROPIC_API_KEY: 'x',
});
const axios = require('axios');
const { createFakeSupabase } = require('../support/fakeSupabase');
const { alertOwner, TEMPLATES } = require('../../services/ownerAlerts');
const { runHandoffNudges } = require('../../services/agent/reminders');
const { setClaudeCall } = require('../../services/agent/claude');
const { ownerHandlers } = require('../../services/agent/owner');
const { getConversation, logMessage, setStatus } = require('../../services/agent/conversations');
const { routeInbound } = require('../../services/inboundRouter');
const { dispatchMetaIncomingMessage, collectWhatsAppTextMessagesFromPayload } = require('../../controllers/whatsappController');
const accounts = require('../../services/whatsappAccounts');

const MIN = 60000, CUSTOMER = 'whatsapp:+233241112222', OWNER = '233209998888', DELIVAGH = 'whatsapp:+233276295769';
let fake, sent, refuse, claudeCalls;
beforeEach(() => {
    accounts.forget();
    fake = createFakeSupabase({
        businesses: [{ id: 'b1', name: 'Glow', status: 'active', ai_engine: 'agent', industry: 'salon', owner_phone: '0209998888', whatsapp_phone_number_id: null }],
        business_settings: [], menus: [], faqs: [], conversations: [], messages: [], support_tickets: [], whatsapp_accounts: [], processed_messages: [], webhook_inbound_logs: [],
        customer_sessions: [{ id: 's1', customer_phone: CUSTOMER, business_name: 'Glow', phase: 'browsing', cart: [] }],
    });
    fake.install();
    sent = []; refuse = () => false; claudeCalls = [];
    setClaudeCall(async p => { claudeCalls.push(p); return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Bot answer' }] }; });
    axios.defaults.adapter = async config => {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        if (refuse(body)) throw Object.assign(new Error('refused'), { response: { status: 400, data: { error: { message: 'refused' } } } });
        sent.push({ to: body.to, type: body.type, text: body.text?.body || '', template: body.template });
        return { data: { messages: [{ id: 'w' + sent.length }] }, status: 200, statusText: 'OK', headers: {}, config, request: {} };
    };
});
const shop = () => fake.db.businesses[0];
const TPL = { name: 'owner_customer_waiting', params: ['Glow', '0241112222', 'Refund\n\nplease'] };

test('alert: ordinary message inside 24 hours, template outside', async () => {
    shop().owner_last_seen_at = new Date(Date.now() - 2 * 3600000).toISOString();
    await alertOwner(shop(), 'Hello', TPL);
    shop().owner_last_seen_at = new Date(Date.now() - 25 * 3600000).toISOString();
    await alertOwner(shop(), 'Hello', TPL);
    assert.deepEqual(sent.map(m => [m.to, m.type]), [[OWNER, 'text'], [OWNER, 'template']]);
    assert.equal(sent[1].template.name, 'owner_customer_waiting');
    assert.equal(sent[1].template.components[0].parameters[2].text, 'Refund please', 'no line breaks');
});

test('alert: before Meta approves the template, the ordinary message is still tried', async () => {
    refuse = b => b.type === 'template';
    assert.equal(await alertOwner(shop(), 'Hello', TPL), true);
    assert.deepEqual(sent.map(m => m.type), ['text']);
    refuse = () => true;
    assert.equal(await alertOwner(shop(), 'Hello', TPL), false, 'never throws');
});

test('templates: one example per blank, and no blank at either end', () => {
    for (const [name, t] of Object.entries(TEMPLATES)) {
        const blanks = [...t.body.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1]));
        assert.deepEqual(blanks, t.example.map((_, i) => i + 1), name);
        assert.doesNotMatch(t.body, /^\{\{|\}\}\.?$/, name);
    }
});

test('an owner message to the Delivagh number opens the 24 hours', async () => {
    await routeInbound({ fromNumber: 'whatsapp:+' + OWNER, text: 'sales today', meta: { phoneNumberId: '1000' } });
    assert.ok(Date.now() - Date.parse(shop().owner_last_seen_at) < 5000);
});

test('loop: an alert that lands on the shop\'s own number is ignored', async () => {
    Object.assign(shop(), { whatsapp_phone_number_id: '5551', owner_phone: '233244000001' });
    for (const status of ['bot', 'human']) {
        fake.db.conversations = [{ id: 'c1', business_name: 'Glow', customer_phone: DELIVAGH, status }];
        await dispatchMetaIncomingMessage({ fromNumber: DELIVAGH, incomingMsg: 'A customer needs you', messageId: 'm-' + status, timestampSec: Math.floor(Date.now() / 1000), type: 'text', phoneNumberId: '5551' });
    }
    assert.equal(sent.length, 0);
    assert.equal(claudeCalls.length, 0);
});

test('the owner answering an alert from the Business app does not become a customer chat', async () => {
    shop().whatsapp_phone_number_id = '5551';
    await accounts.handleAccountWebhook({ object: 'whatsapp_business_account', entry: [{ id: '7', changes: [{ field: 'smb_message_echoes', value: { metadata: { phone_number_id: '5551' }, message_echoes: [{ to: '233276295769', id: 'e1', type: 'text', text: { body: 'reply 0241112222 hi' } }] } }] }] });
    assert.equal(fake.db.conversations.length, 0);
});

// A chat handed over `ago` minutes ago; the bot told the customer the owner was alerted.
async function handedOver(ago) {
    const conv = await getConversation('Glow', CUSTOMER);
    await logMessage(conv, { direction: 'in', sender: 'customer', body: 'I want a refund' });
    await setStatus(conv, 'human', 'Refund');
    await logMessage(conv, { direction: 'out', sender: 'bot', body: 'I have told the owner' });
    const row = fake.db.conversations[0];
    row.human_since = new Date(Date.now() - ago * MIN).toISOString();
    fake.db.messages.forEach((m, i) => { m.created_at = new Date(Date.now() - ago * MIN + (i - 1) * 1000).toISOString(); });
    return row;
}
const say = text => routeInbound({ fromNumber: CUSTOMER, text, meta: { phoneNumberId: '1000' } });

test('30 minutes: the owner is reminded once, even if the customer wrote nothing more', async () => {
    await handedOver(31);
    assert.equal(await runHandoffNudges(), 1);
    assert.equal(await runHandoffNudges(), 0);
    assert.equal(sent[0].template.name, 'owner_customer_still_waiting');
    assert.equal((await say('hello?')).reply, '', 'the bot is still quiet');
});

test('1 hour: the bot tells the customer, helps again, and the chat still waits for the owner', async () => {
    const row = await handedOver(61);
    assert.equal(await runHandoffNudges(), 1);
    assert.equal(await runHandoffNudges(), 0, 'only once');
    assert.match(sent.find(m => m.to === '233241112222').text, /Sorry for the wait/);
    assert.equal(row.status, 'human');
    assert.equal(row.handoff_reason, 'Refund');
    assert.equal((await say('Can I book Monday?')).reply, 'Bot answer');
    assert.match(JSON.stringify(claudeCalls[0].system), /still waiting for the owner about: Refund/);

    // The owner answers: quiet again, same reason, and a new hour starts only if the customer writes.
    await ownerHandlers.reply_to_customer({ business: shop() }, { customer_phone: '0241112222', message: 'Come in tomorrow' });
    assert.equal(row.bot_resumed_at, null);
    assert.equal(row.handoff_reason, 'Refund');
    assert.equal((await say('ok thanks')).reply, '');
});

test('the bot does not step in while the owner spoke last, or right after Take over', async () => {
    const row = await handedOver(300);
    fake.db.messages.push({ id: 'o1', conversation_id: row.id, sender: 'owner', body: 'We are checking', created_at: new Date(Date.now() - 200 * MIN).toISOString() });
    assert.equal(await runHandoffNudges(), 0);
    fake.db.messages[fake.db.messages.length - 1] = { id: 'o2', conversation_id: row.id, sender: 'system', body: 'Owner took over the chat', created_at: new Date(Date.now() - 200 * MIN).toISOString() };
    assert.equal(await runHandoffNudges(), 0);
    assert.equal(row.bot_resumed_at, null);
});

test('after the bot stepped in, an owner reply from the Business app makes it quiet again', async () => {
    shop().whatsapp_phone_number_id = '5551';
    const row = await handedOver(61);
    await runHandoffNudges();
    assert.ok(row.bot_resumed_at);
    await accounts.handleAccountWebhook({ object: 'whatsapp_business_account', entry: [{ id: '7', changes: [{ field: 'smb_message_echoes', value: { metadata: { phone_number_id: '5551' }, message_echoes: [{ to: '233241112222', id: 'e2', type: 'text', text: { body: 'I am here now' } }] } }] }] });
    assert.equal(row.bot_resumed_at, null);
    assert.equal(row.status, 'human');
});

// ── Swipe to reply ──
const ESI = 'whatsapp:+233245556666';
const swipe = (text, quotedId, extra = {}) => routeInbound({ fromNumber: 'whatsapp:+' + OWNER, text, meta: { phoneNumberId: '1000', type: 'text', quotedId, ...extra } });
const toCustomers = () => sent.filter(m => m.to && m.to !== OWNER);
async function twoWaiting() {
    fake.db.owner_alerts = [];
    for (const [phone, name] of [[CUSTOMER, 'Akosua'], [ESI, 'Esi']]) {
        const conv = await getConversation('Glow', phone, name);
        await logMessage(conv, { direction: 'in', sender: 'customer', body: 'help' });
        await setStatus(conv, 'human', 'Refund');
        await alertOwner(shop(), 'alert', null, { customer_phone: phone });
    }
    const id = phone => fake.db.owner_alerts.find(a => a.customer_phone === phone).message_id;
    return { akosua: id(CUSTOMER), esi: id(ESI) };
}

test('swipe: the webhook keeps the id of the message being answered', async () => {
    const items = await collectWhatsAppTextMessagesFromPayload({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: '1000' }, messages: [
        { from: OWNER, id: 'a', timestamp: '1', type: 'text', text: { body: 'hi' }, context: { from: '233276295769', id: 'w9' } },
        { from: OWNER, id: 'b', timestamp: '2', type: 'text', text: { body: 'plain' } },
    ] } }] }] });
    assert.deepEqual(items.map(i => i.quotedId), ['w9', undefined]);
});

test('swipe: each reply goes to the customer the alert was about, also on template alerts', async () => {
    const ids = await twoWaiting();
    await alertOwner(shop(), 'x', TPL, { customer_phone: ESI });
    const tpl = 'w' + sent.length;
    assert.equal(sent[sent.length - 1].type, 'template');
    const r = await swipe('Bring it tomorrow', ids.akosua);
    assert.match(r.reply, /Sent to Akosua \(0241112222\)/);
    await swipe('We open at 9', ids.esi);
    await swipe('And we close at 6', tpl);
    assert.deepEqual(toCustomers().map(m => [m.to, m.text]), [['233241112222', 'Bring it tomorrow'], ['233245556666', 'We open at 9'], ['233245556666', 'And we close at 6']]);
    assert.equal(claudeCalls.length, 0);
});

test('swipe: "hand back" gives that chat back, and the confirmation can be swiped too', async () => {
    const ids = await twoWaiting();
    await dispatchMetaIncomingMessage({ fromNumber: 'whatsapp:+' + OWNER, incomingMsg: 'Come at 3', messageId: 'o1', timestampSec: Math.floor(Date.now() / 1000), type: 'text', phoneNumberId: '1000', quotedId: ids.akosua });
    const confirmation = 'w' + sent.length;
    assert.match(sent[sent.length - 1].text, /Sent to Akosua/);
    await swipe('Hand back', confirmation);
    assert.deepEqual(fake.db.conversations.map(c => c.status), ['bot', 'human']);
    assert.equal(toCustomers().length, 1);
});

test('no swipe and no number: nothing reaches a customer, even if Claude picks one', async () => {
    await twoWaiting();
    let results;
    setClaudeCall(async p => {
        const last = p.messages[p.messages.length - 1];
        if (Array.isArray(last.content)) { results = last.content; return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Not sent' }] }; }
        return { stop_reason: 'tool_use', content: [
            { type: 'tool_use', id: 't1', name: 'reply_to_customer', input: { customer_phone: '0241112222', message: 'Come tomorrow' } },
            { type: 'tool_use', id: 't2', name: 'hand_back', input: { customer_phone: '0241112222' } }] };
    });
    await swipe('Come tomorrow', undefined);
    await swipe('Come tomorrow', 'unknown-message');
    assert.ok(results.every(r => r.is_error));
    assert.equal(toCustomers().length, 0);
    assert.deepEqual(fake.db.conversations.map(c => c.status), ['human', 'human']);
});

test('typed number: still works, but not for a stranger or a half-typed number', async () => {
    await twoWaiting();
    assert.match((await swipe('reply 0241112222 Come tomorrow')).reply, /Sent to Akosua/);
    assert.match((await swipe('reply 0241112223 Come tomorrow')).reply, /nothing was sent/);
    assert.match((await swipe('reply 02411 Come tomorrow')).reply, /nothing was sent/);
    assert.equal(toCustomers().length, 1);
    assert.equal(fake.db.conversations.length, 2);
});

test('swipe: "accept" on an order alert and voice notes are not passed to the customer', async () => {
    const ids = await twoWaiting();
    await alertOwner(shop(), 'New order', null, { customer_phone: ESI, kind: 'order' });
    const order = 'w' + sent.length;
    assert.match((await swipe('Accept', order)).reply, /Nothing was sent/);
    assert.match((await swipe('come at 3', ids.esi, { type: 'audio' })).reply, /nothing was sent/);
    assert.equal(toCustomers().length, 0);
    await swipe('Chicken is finished, is fish ok?', order);
    assert.equal(toCustomers()[0].to, '233245556666');
});

test('swipe: an alert about another owner\'s shop is not used', async () => {
    const ids = await twoWaiting();
    fake.db.owner_alerts.forEach(a => { a.business_name = 'Other Shop'; });
    await swipe('hello', ids.esi);
    assert.equal(toCustomers().length, 0);
});

test('swipe: a failed send says so and leaves the chat as it was', async () => {
    const ids = await twoWaiting();
    fake.db.conversations[0].bot_resumed_at = new Date().toISOString();
    refuse = b => b.to !== OWNER;
    assert.match((await swipe('hello', ids.akosua)).reply, /did not go through/);
    assert.ok(fake.db.conversations[0].bot_resumed_at);
});
