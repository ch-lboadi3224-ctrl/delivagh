// Prints a readable transcript from a harness output file.
const fs = require('fs');
const r = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
for (const e of r.log) {
  if (e.kind === 'step') console.log('\n=== ' + e.note);
  else if (e.kind === 'in') console.log('  CUSTOMER> ' + (e.text ?? e.choose ?? e.raw));
  else if (e.kind === 'harness') console.log('  !! ' + e.note);
  else if (e.kind === 'meta') {
    const b = e.body || {};
    if (b.status === 'read' || b.typing_indicator) continue;
    if (b.type === 'text') console.log('  BOT: ' + b.text.body.replace(/\n/g, ' | ').slice(0, 170));
    else if (b.type === 'interactive') {
      const i = b.interactive;
      const opts = i.type === 'button' ? i.action.buttons.map(x => x.reply.title) : i.type === 'list' ? i.action.sections.flatMap(s => s.rows.map(x => x.title)) : [i.type];
      console.log('  BOT[' + i.type + ']: ' + String(i.body && i.body.text).replace(/\n/g, ' | ').slice(0, 130) + '  => [' + opts.join(', ') + ']');
    } else console.log('  BOT[' + b.type + ']');
  } else if (e.kind === 'db' && process.argv[3] === 'db') console.log('    db ' + e.op + ' ' + e.table + (e.set ? ' ' + JSON.stringify(e.set).slice(0, 110) : ''));
  else if (e.kind === 'ai') console.log('    (AI call ' + e.host + ')');
  else if (e.kind === 'kora' || e.kind === 'paystack') console.log('    (' + e.kind + ' ' + e.method + ' ' + e.path + ')');
  else if (e.kind === 'api') console.log('  API ' + e.call + ' -> ' + e.status + ' ' + (e.body || '').slice(0, 100));
}
console.log('\nappErrors:', r.appErrors.length, [...new Set(r.appErrors)].slice(0, 10));
console.log('unexpected hosts:', r.unexpected);
console.log('orders:', (r.finalDb.orders || []).map(o => [o.status, o.payment_method, o.payment_status, o.total_amount].join('/')));
