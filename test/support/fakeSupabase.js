// In-memory fake of the Supabase REST API (a PostgREST subset) and auth/v1/user.
// Used by the end-to-end harness and by unit tests.
//
//   const fake = createFakeSupabase(seed, { users, log });
//   fake.handler(url, init)  -> { status, data }
//   fake.install()           -> patches globalThis.fetch for SUPABASE_URL; returns restore()
function createFakeSupabase(seed = {}, { users = {}, log = [], host = 'fake.supabase.test', randomIds = false } = {}) {
  const db = JSON.parse(JSON.stringify(seed || {}));
  const failInserts = new Set();
  let idCounter = 0;
  const nextId = () => (randomIds ? (++idCounter, require('crypto').randomUUID()) : '00000000-0000-4000-8000-' + String(++idCounter).padStart(12, '0'));

  function coerce(v) {
    if (v === 'null') return null;
    if (v === 'true') return true;
    if (v === 'false') return false;
    return v;
  }
  function testFilter(cell, expr) {
    const dot = expr.indexOf('.');
    const op = expr.slice(0, dot);
    const val = expr.slice(dot + 1);
    const s = cell === undefined || cell === null ? null : String(cell);
    switch (op) {
      case 'eq': return s === String(coerce(val));
      case 'neq': return s !== String(coerce(val));
      case 'is': return val === 'null' ? s === null : s === val;
      case 'gt': return s !== null && (isNaN(+val) ? s > val : +s > +val);
      case 'gte': return s !== null && (isNaN(+val) ? s >= val : +s >= +val);
      case 'lt': return s !== null && (isNaN(+val) ? s < val : +s < +val);
      case 'lte': return s !== null && (isNaN(+val) ? s <= val : +s <= +val);
      case 'in': return val.replace(/^\(|\)$/g, '').split(',').map(x => x.replace(/^"|"$/g, '')).includes(s);
      case 'ilike': case 'like': {
        const re = new RegExp('^' + val.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[%*]/g, '.*') + '$', 'i');
        return s !== null && re.test(s);
      }
      case 'not': return !testFilter(cell, val);
      default: throw new Error('fake supabase: unsupported op ' + op);
    }
  }
  function matchRow(row, params) {
    for (const [k, v] of params) {
      if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k)) continue;
      if (k === 'or') {
        const parts = v.replace(/^\(|\)$/g, '').split(/,(?![^(]*\))/);
        if (!parts.some(p => { const i = p.indexOf('.'); return testFilter(row[p.slice(0, i)], p.slice(i + 1)); })) return false;
        continue;
      }
      if (!testFilter(row[k], v)) return false;
    }
    return true;
  }

  function handler(url, init = {}) {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    if (u.pathname.startsWith('/auth/v1/user')) {
      const tok = (headers.get('authorization') || '').replace(/^Bearer /, '');
      const user = users[tok];
      return user ? { status: 200, data: user } : { status: 401, data: { msg: 'invalid JWT' } };
    }
    if (u.pathname === '/rest/v1/rpc/plan_usage') { // migrations/2026-12-24_plan_limits.sql
      const { p_from, p_to } = JSON.parse(init.body);
      const count = (t, name, keep) => (db[t] || []).filter(r => r.business_name === name && r.created_at >= p_from && r.created_at < p_to && keep(r)).length;
      return { status: 200, data: (db.businesses || []).map(b => ({
        business_name: b.name,
        orders: count('orders', b.name, o => !['cancelled', 'rejected'].includes(o.status)),
        replies: count('messages', b.name, m => m.sender === 'bot'),
      })) };
    }
    const table = u.pathname.replace('/rest/v1/', '');
    const rows = (db[table] = db[table] || []);
    const params = [...u.searchParams.entries()];
    const prefer = headers.get('prefer') || '';
    const wantsObject = (headers.get('accept') || '').includes('vnd.pgrst.object');
    const body = init.body ? JSON.parse(init.body) : null;
    const respond = result => {
      if (wantsObject) {
        if (result.length !== 1) return { status: 406, data: { code: 'PGRST116', message: 'not exactly one row', details: '', hint: '' } };
        return { status: 200, data: result[0] };
      }
      return { status: method === 'GET' ? 200 : 201, data: result };
    };
    if (method === 'GET' || method === 'HEAD') {
      let res = rows.filter(r => matchRow(r, params));
      const order = u.searchParams.get('order');
      if (order) {
        const [col, dir] = order.split(',')[0].split('.');
        res = [...res].sort((a, b) => {
          const x = a[col] ?? '', y = b[col] ?? '';
          const c = x < y ? -1 : x > y ? 1 : (a._seq || 0) - (b._seq || 0);
          return dir === 'desc' ? -c : c;
        });
      }
      const limit = u.searchParams.get('limit');
      if (limit) res = res.slice(0, +limit);
      return respond(res);
    }
    const clean = r => { const c = { ...r }; delete c._seq; return c; };
    if (method === 'POST') {
      if (failInserts.has(table)) {
        log.push({ kind: 'db', op: 'insert-failed', table });
        return { status: 500, data: { code: 'XX000', message: 'injected failure', details: '', hint: '' } };
      }
      const items = Array.isArray(body) ? body : [body];
      const conflict = (u.searchParams.get('on_conflict') || '').split(',').filter(Boolean);
      const merged = [];
      for (const item of items) {
        if (table === 'processed_messages' && rows.some(r => r.message_id === item.message_id)) {
          return { status: 409, data: { code: '23505', message: 'duplicate key', details: '', hint: '' } };
        }
        const hit = conflict.length && rows.find(r => conflict.every(c => String(r[c]) === String(item[c])));
        if (hit && prefer.includes('ignore-duplicates')) continue;
        if (hit) { Object.assign(hit, item, { updated_at: new Date().toISOString() }); merged.push(hit); continue; }
        const row = { id: nextId(), created_at: new Date().toISOString(), _seq: idCounter, ...item };
        rows.push(row);
        merged.push(row);
      }
      log.push({ kind: 'db', op: conflict.length ? 'upsert' : 'insert', table, rows: items });
      return prefer.includes('return=representation') ? respond(merged.map(clean)) : { status: 201, data: null };
    }
    if (method === 'PATCH') {
      const res = rows.filter(r => matchRow(r, params));
      res.forEach(r => Object.assign(r, body));
      log.push({ kind: 'db', op: 'update', table, where: params.filter(([k]) => k !== 'select'), set: body, matched: res.length });
      return prefer.includes('return=representation') ? respond(res.map(clean)) : { status: 204, data: null };
    }
    if (method === 'DELETE') {
      const res = rows.filter(r => matchRow(r, params));
      db[table] = rows.filter(r => !res.includes(r));
      log.push({ kind: 'db', op: 'delete', table, where: params.filter(([k]) => k !== 'select'), matched: res.length });
      return prefer.includes('return=representation') ? respond(res.map(clean)) : { status: 204, data: null };
    }
    throw new Error('fake supabase: method ' + method);
  }

  // For unit tests: route fetch() calls for the fake host here, everything else
  // to `other` (default: refuse, so a test never reaches the network).
  function install(other) {
    const prev = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url || String(input);
      if (new URL(url).hostname === host) {
        const r = handler(url, init);
        return new Response(r.status === 204 || r.data === null ? null : JSON.stringify(r.data), { status: r.status, headers: { 'content-type': 'application/json' } });
      }
      if (other) return other(input, init);
      throw new Error('test tried to reach ' + url);
    };
    return () => { globalThis.fetch = prev; };
  }

  return { db, log, failInserts, handler, install, clean: () => Object.fromEntries(Object.entries(db).map(([t, rows]) => [t, rows.map(r => { const c = { ...r }; delete c._seq; return c; })])) };
}

module.exports = { createFakeSupabase };
