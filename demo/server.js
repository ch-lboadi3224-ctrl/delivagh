// Delivagh demo: the real bot and the real Claude agent, with everything else faked.
//
//   npm run demo        then open http://localhost:3556
//
// Supabase is an in-memory copy seeded with three shops (demo/seed.js), WhatsApp
// and Kora are faked, and the chat page plays the customers and the shop owners.
// Only ANTHROPIC_API_KEY is read from .env; nothing touches the real database,
// WhatsApp number or payment account.
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const APP_PORT = Number(process.env.DEMO_APP_PORT || 3555);
const UI_PORT = Number(process.env.DEMO_PORT || 3556);
const KORA_SECRET = 'demo-kora-secret';

// Replace every other setting so nothing real can be reached.
for (const k of Object.keys(process.env)) {
    if (/^(SUPABASE|META|KORA|PAYSTACK|GROQ|GOOGLE|CF_|SENTRY|WHATSAPP|FLOW|ADMIN)/.test(k)) delete process.env[k];
}
Object.assign(process.env, {
    PORT: String(APP_PORT), NODE_ENV: 'development',
    SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
    META_ACCESS_TOKEN: 'demo', META_PHONE_NUMBER_ID: '1000', META_WEBHOOK_VERIFY_TOKEN: 'demo',
    GROQ_API_KEY: 'demo', KORA_SECRET_KEY: KORA_SECRET, KORA_PUBLIC_KEY: 'demo', KORA_WEBHOOK_URL: `http://127.0.0.1:${APP_PORT}/kora/webhook`,
    ADMIN_SECRET_KEY: 'demo-admin',
});
if (ANTHROPIC_API_KEY) process.env.ANTHROPIC_API_KEY = ANTHROPIC_API_KEY;

const { createFakeSupabase } = require('../test/support/fakeSupabase');
const { buildRows, SHOPS, OWNERS } = require('./seed');

const seed = {
    ...buildRows(),
    bot_settings: [{ id: 1, bot_enabled: true }],
    customers: [], customer_sessions: [], conversation_history: [], orders: [], carts: [], processed_messages: [],
    conversations: [], messages: [], support_tickets: [], bookings: [], ledger_entries: [], webhook_inbound_logs: [],
};
// `npm run demo:open` keeps every shop open all day, so the demo works at night too.
if (process.argv.includes('--open') || process.env.DEMO_ALWAYS_OPEN) {
    for (const st of seed.business_settings) Object.assign(st, { open_time: '00:00', close_time: '23:59' });
    for (const a of seed.availability) Object.assign(a, { opens: '00:00', closes: '23:59' });
    for (const business_name of new Set(seed.availability.map(a => a.business_name))) {
        seed.availability.push({ business_name, weekday: 0, opens: '00:00', closes: '23:59' });   // Sundays too
    }
}
// `npm run demo:dashboard` also fills two weeks of history and lets the vendor
// dashboard sign in to this fake database (see the bottom of this file).
const DASHBOARD = process.argv.includes('--dashboard');
const SUPA_PORT = Number(process.env.DEMO_SUPABASE_PORT || 3557);
const demoUsers = {};   // access token -> auth user
if (DASHBOARD) {
    const history = require('./history').buildHistory();
    for (const [table, rows] of Object.entries(history)) seed[table] = [...(seed[table] || []), ...rows];
    for (const shop of SHOPS) {
        const user = {
            id: 'demo-user-' + shop.key, aud: 'authenticated', role: 'authenticated', email: shop.key + '@demo.delivagh.app',
            email_confirmed_at: '2026-01-01T00:00:00Z', app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z',
        };
        demoUsers['demo-token-' + shop.key] = user;
        const biz = seed.businesses.find(b => b.name === shop.business.name);
        biz.user_id = user.id;
        biz.email = user.email;
    }
}
const fake = createFakeSupabase(seed, { randomIds: true, users: demoUsers });

// ── Outbound traffic ──
const events = [];   // everything the bot sent, per recipient
const transcripts = {}; // voice-note media id -> what the "customer said"
let wamid = 0;
const digits = to => {
    const d = String(to || '').replace(/\D/g, '');
    return d.startsWith('0') ? '233' + d.slice(1) : d;
};

function external(url, method, body) {
    const u = new URL(url);
    if (u.hostname === 'graph.facebook.com' && method === 'GET') {
        return { status: 200, data: { url: 'https://lookaside.fbsbx.com/media' + u.pathname, mime_type: 'audio/ogg' } };
    }
    if (u.hostname === 'lookaside.fbsbx.com') return { status: 200, data: 'demo-audio' };
    if (u.hostname === 'api.groq.com' && u.pathname.endsWith('/audio/transcriptions')) {
        const id = Object.keys(transcripts).pop();
        const text = transcripts[id] || '';
        delete transcripts[id];
        return { status: 200, data: { text } };
    }
    if (u.hostname === 'graph.facebook.com') {
        if (body && body.to && body.type !== undefined && body.status !== 'read') {
            events.push({
                seq: events.length + 1, at: new Date().toISOString(), to: digits(body.to), type: body.type,
                text: body.text?.body || '', interactive: body.interactive || null,
            });
        }
        return { status: 200, data: { messages: [{ id: 'wamid.demo.' + (++wamid) }], success: true } };
    }
    if (u.hostname === 'api.korapay.com') {
        const reference = body?.reference || u.pathname.split('/').pop();
        events.push({ seq: events.length + 1, at: new Date().toISOString(), to: 'kora', type: 'kora', text: `${method} ${u.pathname} ${reference || ''}` });
        return { status: 200, data: { status: true, message: 'ok', data: { reference, status: method === 'GET' ? 'success' : 'processing', amount: body?.amount, auth_model: 'OTP' } } };
    }
    // Legacy-engine AI helpers (Groq, Gemini, Workers AI): a neutral answer so the
    // demo never depends on those keys. The agent shops use Claude instead.
    if (u.hostname === 'api.groq.com') {
        return { status: 200, data: { id: 'c', object: 'chat.completion', created: 1, model: 'demo', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"intent":"unknown"}' } }], usage: {} } };
    }
    if (u.hostname === 'generativelanguage.googleapis.com') return { status: 200, data: { candidates: [{ content: { parts: [{ text: '' }] } }] } };
    if (u.hostname === 'api.cloudflare.com') return { status: 200, data: { result: { response: '' } } };
    return { status: 500, data: { error: 'demo: no fake for ' + u.hostname } };
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url || String(input);
    const host = new URL(url).hostname;
    if (host === '127.0.0.1' || host === 'localhost' || host === 'api.anthropic.com') return realFetch(input, init);
    let merged = init;
    if (input && typeof input === 'object' && input.method) {
        merged = { method: input.method, headers: input.headers, body: init.body ?? (input.method !== 'GET' ? await input.clone().text() : undefined), ...init };
    }
    let r;
    if (host === 'fake.supabase.test') r = fake.handler(url, merged);
    else {
        let b = null;
        try { b = merged.body ? JSON.parse(merged.body) : null; } catch { b = null; }
        r = external(url, (merged.method || 'GET').toUpperCase(), b);
    }
    return new Response(r.status === 204 || r.data === null ? null : JSON.stringify(r.data), { status: r.status, headers: { 'content-type': 'application/json' } });
};
const axios = require('axios');
axios.defaults.adapter = async config => {
    const full = config.baseURL && !/^https?:/.test(config.url) ? config.baseURL + config.url : config.url;
    let b = config.data;
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch { /* keep */ } }
    const r = external(full, (config.method || 'get').toUpperCase(), b);
    const response = { data: r.data, status: r.status, statusText: 'x', headers: {}, config, request: {} };
    if (r.status >= 400) { const e = new Error('Request failed ' + r.status); e.response = response; throw e; }
    return response;
};

// ── Boot the real app ──
require('../index.js');

// ── Talking to the app like WhatsApp does ──
let inSeq = 0;
const post = (urlPath, json, headers = {}) => new Promise((resolve, reject) => {
    const data = JSON.stringify(json);
    const req = http.request({ host: '127.0.0.1', port: APP_PORT, method: 'POST', path: urlPath, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...headers } }, res => {
        let out = '';
        res.on('data', d => { out += d; });
        res.on('end', () => resolve({ status: res.statusCode, body: out }));
    });
    req.on('error', reject);
    req.end(data);
});
function metaPayload(from, name, message) {
    return { object: 'whatsapp_business_account', entry: [{ id: 'demo', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp', metadata: { phone_number_id: '1000' },
        contacts: [{ profile: { name }, wa_id: from }],
        messages: [{ from, id: 'wamid.in.' + Date.now() + '.' + (++inSeq), timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
    } }] }] };
}

function inbound({ from, name, text, choose, voice }) {
    if (choose) {
        const kind = choose.kind === 'list' ? 'list_reply' : 'button_reply';
        return metaPayload(from, name, { type: 'interactive', interactive: { type: kind, [kind]: { id: choose.id, title: choose.title } } });
    }
    if (voice !== undefined) {
        const mediaId = 'voice' + (++inSeq);
        transcripts[mediaId] = voice;
        return metaPayload(from, name, { type: 'audio', audio: { id: mediaId, mime_type: 'audio/ogg' } });
    }
    return metaPayload(from, name, { type: 'text', text: { body: text } });
}

async function simulateMomoSuccess(orderId) {
    const order = fake.db.orders.find(o => String(o.id) === String(orderId))
        || [...fake.db.orders].reverse().find(o => o.payment_status !== 'paid');
    if (!order) return { error: 'No unpaid order to pay.' };
    const data = { reference: 'DELIVAGH-' + order.id, amount: order.total_amount, status: 'success' };
    const signature = crypto.createHmac('sha256', KORA_SECRET).update(JSON.stringify(data)).digest('hex');
    const r = await post('/kora/webhook', { event: 'charge.success', data }, { 'x-korapay-signature': signature });
    return { status: r.status, order: order.id };
}

const personas = [
    { id: '233241000001', name: 'Kofi Mensah', role: 'customer' },
    { id: '233241000002', name: 'Abena Owusu', role: 'customer' },
    ...SHOPS.map(s => ({ id: OWNERS[s.key], name: s.business.name, role: 'owner' })),
];

function state() {
    const db = fake.clean();
    return {
        personas,
        orders: db.orders.slice(-15).reverse(),
        bookings: db.bookings.slice(-15).reverse(),
        tickets: db.support_tickets.slice(-10).reverse(),
        ledger: db.ledger_entries.slice(-10).reverse(),
        conversations: db.conversations,
        claude: !!process.env.ANTHROPIC_API_KEY,
    };
}

// ── The demo page ──
const page = () => fs.readFileSync(path.join(__dirname, 'index.html'));
http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    try {
        if (req.method === 'GET' && u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(page()); }
        if (req.method === 'GET' && u.pathname === '/events') return send(200, events.filter(e => e.seq > Number(u.searchParams.get('since') || 0)));
        if (req.method === 'GET' && u.pathname === '/state') return send(200, state());
        if (req.method === 'GET' && u.pathname === '/usage') return send(200, require('../services/agent/claude').usageLog);
        if (req.method === 'POST') {
            let raw = '';
            for await (const chunk of req) raw += chunk;
            const body = raw ? JSON.parse(raw) : {};
            if (u.pathname === '/send') {
                const r = await post('/whatsapp/webhook', inbound(body));
                return send(200, { status: r.status });
            }
            if (u.pathname === '/momo-success') return send(200, await simulateMomoSuccess(body.orderId));
        }
        send(404, { error: 'not found' });
    } catch (e) {
        send(500, { error: e.message });
    }
}).listen(UI_PORT, () => {
    console.log(`\nDelivagh demo: open http://localhost:${UI_PORT}`);
    console.log(process.env.ANTHROPIC_API_KEY ? 'Claude: on (real API)' : 'Claude: OFF. Put ANTHROPIC_API_KEY in .env to use the agent.');
});

module.exports = { fake, events, simulateMomoSuccess, post, inbound };

// ── Fake Supabase over HTTP, for the vendor dashboard ──
// Run the dashboard with `npm run dev:demo` (in delivagh-dashboard) and sign in
// as chopbar@demo.delivagh.app, pharmacy@demo.delivagh.app or
// boutique@demo.delivagh.app. Any password works: nothing here is real.
if (DASHBOARD) {
    const session = token => ({
        access_token: token, token_type: 'bearer', expires_in: 86400, expires_at: Math.floor(Date.now() / 1000) + 86400,
        refresh_token: 'refresh-' + token, user: demoUsers[token],
    });
    const cors = {
        'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range',
    };
    http.createServer((req, res) => {
        let raw = '';
        req.on('data', d => { raw += d; });
        req.on('end', () => {
            const send = (status, data) => {
                res.writeHead(status, { ...cors, 'content-type': 'application/json' });
                res.end(data === null || data === undefined ? '' : JSON.stringify(data));
            };
            if (req.method === 'OPTIONS') return send(204, null);
            const u = new URL(req.url, 'http://x');
            let body = {};
            try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
            if (u.pathname === '/auth/v1/token') {
                let token = null;
                if (u.searchParams.get('grant_type') === 'password') {
                    token = Object.keys(demoUsers).find(t => demoUsers[t].email === String(body.email || '').toLowerCase());
                } else if (u.searchParams.get('grant_type') === 'refresh_token') {
                    token = String(body.refresh_token || '').replace(/^refresh-/, '');
                }
                if (!token || !demoUsers[token]) return send(400, { error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' });
                return send(200, session(token));
            }
            if (u.pathname === '/auth/v1/logout') return send(204, null);
            if (u.pathname === '/auth/v1/user' && req.method === 'PUT') {
                const token = (req.headers.authorization || '').replace(/^Bearer /, '');
                return demoUsers[token] ? send(200, demoUsers[token]) : send(401, { msg: 'invalid JWT' });
            }
            if (u.pathname.startsWith('/auth/v1/user') || u.pathname.startsWith('/rest/v1/')) {
                const r = fake.handler('https://fake.supabase.test' + req.url, { method: req.method, headers: req.headers, body: raw || undefined });
                return send(r.status, r.data);
            }
            if (u.pathname.startsWith('/storage/v1/')) return send(400, { error: 'Uploads are off in the demo' });
            return send(404, { error: 'demo: not faked ' + u.pathname });
        });
    }).listen(SUPA_PORT, () => console.log('Fake Supabase for the dashboard: http://localhost:' + SUPA_PORT));
}
