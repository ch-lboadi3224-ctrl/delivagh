// Differential harness: boots the REAL app from <root>, fakes only external services, drives a scripted
// conversation over HTTP, and writes every outbound call and DB write to <out>.
// Usage: NODE_PATH=<repo>/node_modules node harness.js <root> <out.json> [scenario.js]
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');

const root = path.resolve(process.argv[2]);
const outFile = path.resolve(process.argv[3]);
const scenarioFile = path.resolve(process.argv[4] || path.join(__dirname, 'scenario.js'));
const PORT = 38900 + Math.floor(Math.random() * 90);

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

Object.assign(process.env, {
  PORT: String(PORT), NODE_ENV: 'test',
  SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
  GROQ_API_KEY: 'g1', GROQ_API_KEY_2: 'g2', GOOGLE_AI_KEY: 'gem',
  KORA_SECRET_KEY: 'kora-secret', KORA_WEBHOOK_URL: 'https://x.test/kora/webhook',
  PAYSTACK_SECRET_KEY: 'pay-secret', META_ACCESS_TOKEN: 'meta', META_PHONE_NUMBER_ID: '1000',
  META_WEBHOOK_VERIFY_TOKEN: 'verify', ADMIN_SECRET_KEY: 'admin-key', WHATSAPP_FLOW_ID: 'flow1',
  FLOW_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n'), CF_ACCOUNT_ID: 'cf', CF_API_TOKEN: 'cf',
});
delete process.env.SENTRY_DSN;

const realFetch = globalThis.fetch;
const log = [];          // ordered record of everything observable
const unexpected = [];   // hosts we did not fake
let lastActivity = Date.now();
const touch = () => { lastActivity = Date.now(); };

// ── Fake Supabase (in-process PostgREST subset, shared with the unit tests) ──
const scenario = require(scenarioFile);
const { createFakeSupabase } = require('../support/fakeSupabase');
const fake = createFakeSupabase(scenario.seed, { users: scenario.users, log });
const db = fake.db;
const failInserts = fake.failInserts;
const supabaseHandler = fake.handler;

// ── Fake Meta / AI / payments ──
const lastInteractive = {};
let interactiveFails = false;
let wamid = 0;
// scenario.aiReply may be a fixed string or a function of the prompt messages.
const aiText = msgs => (typeof scenario.aiReply === 'function' ? scenario.aiReply(msgs) : scenario.aiReply) || 'Sure, how can I help?';
function externalHandler(url, method, body) {
  const u = new URL(url);
  if (u.hostname === 'fake.supabase.test') throw new Error('unreachable');
  if (u.hostname === 'graph.facebook.com' && method === 'GET') {
    // Media lookup for voice notes and photos
    log.push({ kind: 'media', path: u.pathname });
    return { status: 200, data: { url: 'https://lookaside.fbsbx.com/media' + u.pathname, mime_type: /img/.test(u.pathname) ? 'image/jpeg' : 'audio/ogg' } };
  }
  if (u.hostname === 'lookaside.fbsbx.com') return { status: 200, data: 'fake-media-bytes' };
  if (u.hostname === 'api.groq.com' && u.pathname.endsWith('/audio/transcriptions')) {
    log.push({ kind: 'ai', host: u.hostname, transcription: true });
    return { status: 200, data: { text: scenario.transcript || '' } };
  }
  if (u.hostname === 'graph.facebook.com') {
    log.push({ kind: 'meta', method, path: u.pathname, body });
    // Scenario can make WhatsApp refuse buttons, lists and forms
    if (interactiveFails && body && body.type === 'interactive') {
      return { status: 400, data: { error: { message: 'interactive refused (test)' } } };
    }
    if (body && body.to && body.type === 'interactive') lastInteractive[body.to] = body.interactive;
    return { status: 200, data: { messages: [{ id: 'wamid.' + (++wamid) }], success: true } };
  }
  if (u.hostname === 'api.groq.com') {
    const msgs = (body && body.messages) || [];
    const prompt = msgs.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('|');
    log.push({ kind: 'ai', host: u.hostname, model: body && body.model, promptChars: prompt.length, promptHash: crypto.createHash('sha1').update(prompt.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '')).digest('hex').slice(0, 12) });
    return { status: 200, data: { id: 'c1', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: aiText(msgs) } }], usage: {} } };
  }
  if (u.hostname === 'generativelanguage.googleapis.com') {
    const msgs = ((body && body.contents) || []).map(c => ({ role: c.role, content: c.parts.map(p => p.text).join('') }));
    log.push({ kind: 'ai', host: u.hostname });
    return { status: 200, data: { candidates: [{ content: { parts: [{ text: aiText(msgs) }] } }] } };
  }
  if (u.hostname === 'api.korapay.com') {
    log.push({ kind: 'kora', method, path: u.pathname, body });
    return { status: 200, data: { status: true, message: 'ok', data: { reference: (body && body.reference) || 'kora-ref', status: 'processing', checkout_url: 'https://checkout.test/x', amount: body && body.amount } } };
  }
  if (u.hostname === 'api.paystack.co') {
    log.push({ kind: 'paystack', method, path: u.pathname, body });
    return { status: 200, data: { status: true, data: { authorization_url: 'https://paystack.test/x', reference: 'ps-ref', status: 'success' } } };
  }
  if (u.hostname === 'api.cloudflare.com') {
    log.push({ kind: 'cf', path: u.pathname });
    return { status: 200, data: { result: { response: '[]' } } };
  }
  unexpected.push(method + ' ' + url);
  return { status: 500, data: { error: 'unfaked host ' + u.hostname } };
}

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url || String(input);
  if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
  touch();
  let merged = init;
  if (input && typeof input === 'object' && input.method) {
    merged = { method: input.method, headers: input.headers, body: init.body ?? (input.method !== 'GET' ? await input.clone().text() : undefined), ...init };
  }
  let r;
  if (url.startsWith('https://fake.supabase.test')) {
    r = supabaseHandler(url, merged);
  } else {
    let b = null;
    try { b = merged.body ? JSON.parse(merged.body) : null; } catch { b = null; }
    r = externalHandler(url, (merged.method || 'GET').toUpperCase(), b);
  }
  touch();
  const noBody = r.status === 204;
  return new Response(noBody || r.data === null ? null : JSON.stringify(r.data), { status: r.data === null && r.status === 201 ? 201 : r.status, headers: { 'content-type': 'application/json' } });
};

const axios = require('axios');
axios.defaults.adapter = async config => {
  touch();
  const full = config.baseURL && !/^https?:/.test(config.url) ? config.baseURL + config.url : config.url;
  let b = config.data;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { /* keep string */ } }
  const r = externalHandler(full, (config.method || 'get').toUpperCase(), b);
  touch();
  const response = { data: r.data, status: r.status, statusText: 'x', headers: {}, config, request: {} };
  if (r.status >= 400) { const e = new Error('Request failed ' + r.status); e.response = response; e.isAxiosError = true; throw e; }
  return response;
};

// ── Driver ──
const httpCall = (method, urlPath, { json, raw, headers = {} } = {}) => new Promise((resolve, reject) => {
  const data = json !== undefined ? JSON.stringify(json) : raw;
  const req = http.request({ host: '127.0.0.1', port: PORT, method, path: urlPath, headers: { ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...headers } }, res => {
    let out = '';
    res.on('data', d => { out += d; });
    res.on('end', () => resolve({ status: res.statusCode, body: out }));
  });
  req.on('error', reject);
  if (data) req.write(data);
  req.end();
});
const idle = async (ms = 800) => {
  touch();
  const start = Date.now();
  while (Date.now() - lastActivity < ms) {
    await new Promise(r => setTimeout(r, 50));
    if (Date.now() - start > 20000) { log.push({ kind: 'harness', note: 'idle timeout' }); break; }
  }
};
let msgSeq = 0;
function metaPayload(from, message) {
  return { object: 'whatsapp_business_account', entry: [{ id: 'e', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp', metadata: { phone_number_id: '1000' },
    contacts: [{ profile: { name: 'Test' }, wa_id: from }],
    messages: [{ from, id: 'wamid.in.' + (++msgSeq), timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
  } }] }] };
}
function optionsOf(interactive) {
  if (!interactive) return [];
  if (interactive.type === 'button') return interactive.action.buttons.map(b => ({ id: b.reply.id, title: b.reply.title, kind: 'button_reply' }));
  if (interactive.type === 'list') return interactive.action.sections.flatMap(s => s.rows.map(r => ({ id: r.id, title: r.title, description: r.description, kind: 'list_reply' })));
  return [];
}
const api = {
  log, db, http: httpCall, idle, publicKey,
  async text(from, body) {
    log.push({ kind: 'in', from, text: body });
    const r = await httpCall('POST', '/whatsapp/webhook', { json: metaPayload(from, { type: 'text', text: { body } }) });
    log.push({ kind: 'webhook_status', status: r.status });
    await idle();
  },
  async choose(from, pattern) {
    const opts = optionsOf(lastInteractive[from]);
    const opt = opts.find(o => pattern.test(o.title));
    if (!opt) { log.push({ kind: 'harness', note: 'NO OPTION ' + pattern + ' among ' + opts.map(o => o.title).join(' / ') }); return false; }
    log.push({ kind: 'in', from, choose: opt.title });
    const r = await httpCall('POST', '/whatsapp/webhook', { json: metaPayload(from, { type: 'interactive', interactive: { type: opt.kind, [opt.kind]: { id: opt.id, title: opt.title } } }) });
    log.push({ kind: 'webhook_status', status: r.status });
    await idle();
    return true;
  },
  failInteractive(on) { interactiveFails = on; },
  async voice(from, mediaId) {
    log.push({ kind: 'in', from, raw: 'voice note' });
    await httpCall('POST', '/whatsapp/webhook', { json: metaPayload(from, { type: 'audio', audio: { id: mediaId, mime_type: 'audio/ogg' } }) });
    await idle();
  },
  async photo(from, mediaId, caption) {
    log.push({ kind: 'in', from, raw: 'photo' + (caption ? ': ' + caption : '') });
    await httpCall('POST', '/whatsapp/webhook', { json: metaPayload(from, { type: 'image', image: { id: mediaId, ...(caption ? { caption } : {}) } }) });
    await idle();
  },
  async location(from, latitude, longitude, name) {
    log.push({ kind: 'in', from, raw: 'location pin' });
    await httpCall('POST', '/whatsapp/webhook', { json: metaPayload(from, { type: 'location', location: { latitude, longitude, name } }) });
    await idle();
  },
  async raw(from, message) {
    log.push({ kind: 'in', from, raw: message.type });
    await httpCall('POST', '/whatsapp/webhook', { json: metaPayload(from, message) });
    await idle();
  },
  note(n) { log.push({ kind: 'step', note: n }); },
  async call(label, method, urlPath, opts) {
    const r = await httpCall(method, urlPath, opts);
    log.push({ kind: 'api', call: label, status: r.status, body: r.body.slice(0, 400) });
    await idle();
    return r;
  },
  failInsertsTo(table) { failInserts.add(table); },
  clearFailures() { failInserts.clear(); },
  async duplicate(from, body) {
    const payload = metaPayload(from, { type: 'text', text: { body } });
    log.push({ kind: 'in', from, text: body + ' (delivered twice)' });
    await httpCall('POST', '/whatsapp/webhook', { json: payload });
    await httpCall('POST', '/whatsapp/webhook', { json: payload });
    await idle();
  },
  async burst(from, bodies) {
    log.push({ kind: 'in', from, text: bodies.join(' + ') + ' (rapid burst)' });
    await Promise.all(bodies.map(body => httpCall('POST', '/whatsapp/webhook', { json: metaPayload(from, { type: 'text', text: { body } }) })));
    await idle(1200);
  },
};

function normalize(v) {
  return JSON.parse(JSON.stringify(v, (k, val) => {
    if (typeof val !== 'string') return val;
    return val
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|\+00:00)?/g, '<ts>')
      .replace(/wamid\.in\.\d+/g, 'wamid.in.N');
  }).replace(/"(meta_timestamp|created_at|updated_at|delivered_at|last_seen_at|last_message_at|expires_at|flow_token|entry_date|paid_at|reminder_sent_at)":"[^"]*"/g, '"$1":"<ts>"'));
}

(async () => {
  process.chdir(root);
  const realLog = console.log, realWarn = console.warn, realErr = console.error;
  const appErrors = [];
  console.log = () => {};
  console.warn = () => {};
  console.error = (...a) => { appErrors.push(a.map(String).join(' ').split('\n')[0].slice(0, 160)); };
  process.on('uncaughtException', e => { appErrors.push('UNCAUGHT ' + e.message); });
  process.on('unhandledRejection', e => { appErrors.push('UNHANDLED ' + (e && e.message)); });
  require(path.join(root, 'index.js'));
  await new Promise(r => setTimeout(r, 800));
  await idle(300);
  log.length = 0;
  await scenario.run(api);
  await idle();
  fs.writeFileSync(outFile, JSON.stringify(normalize({ log, finalDb: Object.fromEntries(Object.entries(db).map(([t, rows]) => [t, rows.map(r => { const c = { ...r }; delete c._seq; return c; })])), appErrors, unexpected }), null, 1));
  realLog(`events=${log.length} appErrors=${appErrors.length} unexpected=${unexpected.length} -> ${outFile}`);
  void realWarn; void realErr;
  process.exit(0);
})().catch(e => { process.stderr.write('HARNESS FAILED: ' + e.stack + '\n'); process.exit(2); });
