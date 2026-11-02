// Compares two harness outputs event by event, plus final DB state.
const fs = require('fs');
const [a, b] = process.argv.slice(2, 4).map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
const short = e => {
  if (!e) return '(nothing)';
  if (e.kind === 'meta') {
    const m = e.body || {};
    if (m.type === 'text') return 'BOT: ' + m.text.body.replace(/\n/g, ' | ').slice(0, 120);
    if (m.type === 'interactive') return 'BOT[' + m.interactive.type + ']: ' + String(m.interactive.body && m.interactive.body.text).replace(/\n/g, ' | ').slice(0, 110);
    return 'meta ' + (m.status || m.type || e.path);
  }
  return JSON.stringify(e).slice(0, 150);
};
const count = l => l.reduce((m, e) => { m[e.kind] = (m[e.kind] || 0) + 1; return m; }, {});
console.log('A events', a.log.length, JSON.stringify(count(a.log)));
console.log('B events', b.log.length, JSON.stringify(count(b.log)));

// Split by scenario section so one expected divergence can't hide or cascade into the others.
const sections = l => { const s = []; let cur = { name: '(start)', ev: [] }; for (const e of l) { if (e.kind === 'step') { s.push(cur); cur = { name: e.note, ev: [] }; } else cur.ev.push(e); } s.push(cur); return s; };
const sa = sections(a.log), sb = sections(b.log);
let totalDiff = 0;
for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
  const x = sa[i] || { name: '(missing)', ev: [] }, y = sb[i] || { name: '(missing)', ev: [] };
  const diffs = [];
  for (let j = 0; j < Math.max(x.ev.length, y.ev.length); j++) {
    if (JSON.stringify(x.ev[j]) !== JSON.stringify(y.ev[j])) diffs.push(j);
  }
  totalDiff += diffs.length;
  console.log(`${diffs.length === 0 ? 'SAME' : 'DIFF'}  ${x.name}  (${x.ev.length} vs ${y.ev.length} events${diffs.length ? ', ' + diffs.length + ' differ' : ''})`);
  for (const j of diffs.slice(0, 4)) {
    console.log('      A: ' + short(x.ev[j]));
    console.log('      B: ' + short(y.ev[j]));
  }
}
const tables = new Set([...Object.keys(a.finalDb), ...Object.keys(b.finalDb)]);
for (const t of tables) {
  const same = JSON.stringify(a.finalDb[t]) === JSON.stringify(b.finalDb[t]);
  if (!same) console.log(`DB DIFF ${t}: ${(a.finalDb[t] || []).length} vs ${(b.finalDb[t] || []).length} rows`);
}
const uniq = l => [...new Set(l)];
console.log('A appErrors:', JSON.stringify(uniq(a.appErrors)));
console.log('B appErrors:', JSON.stringify(uniq(b.appErrors)));
console.log('unexpected hosts:', JSON.stringify(uniq([...a.unexpected, ...b.unexpected])));
console.log('TOTAL differing events:', totalDiff);
