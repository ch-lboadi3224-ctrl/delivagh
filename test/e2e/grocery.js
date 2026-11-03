// Grocery shop checks: big catalogue browsing, sizes, dozens, minimum order,
// out-of-stock preference, grocery wording, shopping-list photos.
// Usage: node test/e2e/harness.js . out.json test/e2e/grocery.js && node test/e2e/show.js out.json
const wa = n => 'whatsapp:+' + n;
const phones = Array.from({ length: 20 }, (_, i) => '2332500003' + String(i).padStart(2, '0'));
const SHOP = 'Adom Provisions';

const products = [
  ...[['Milk 1L', 18], ['Milo 400g', 45], ['Bread', 15], ['Eggs', 2], ['Sugar 1kg', 20], ['Oats 500g', 30]]
    .map(([n, p]) => [n, p, 'Breakfast']),
  ...[['Rice 5kg', 120], ['Rice 25kg', 520], ['Gari 2kg', 35], ['Spaghetti 500g', 12]]
    .map(([n, p]) => [n, p, 'Rice & Grains']),
  ...[['Coca-Cola 500ml', 10], ['Voltic Water 1.5L', 7], ['Malta Guinness', 12], ['Sobolo 500ml', 8], ['Orange Juice 1L', 25],
    ['Fanta 500ml', 10], ['Sprite 500ml', 10], ['Club Beer', 15], ['Alvaro', 12], ['Pineapple Juice 1L', 25], ['Energy Drink', 15], ['Yoghurt 500ml', 22]]
    .map(([n, p]) => [n, p, 'Drinks']),
  ...Array.from({ length: 52 }, (_, i) => [`Household Item ${String(i + 1).padStart(2, '0')}`, 5 + i, 'Household']),
].map(([item_name, item_price, category], i) => ({ id: 'g' + i, business_name: SHOP, item_name, item_price, category, item_description: '', available: true }));

function fakeAI(msgs) {
  const all = msgs.map(m => m.content).join('\n');
  if (/shopping or order list/.test(all)) return self.photoText;
  const system = msgs.find(m => m.role === 'system')?.content || '';
  const listed = (system.match(/^- .+\| GHS/gm) || []).length;
  const shortlist = /only the closest matches are listed/.test(system);
  return JSON.stringify({ action: 'answer', reply: `AI-ANSWER listed=${listed} shortlist=${shortlist} grocery=${/grocery and provisions shop/.test(system)}` });
}

const self = module.exports = {
  seed: {
    registered_businesses: [{ id: 'g1', business_name: SHOP, phone: '233500000009', active: true }],
    businesses: [{ id: 'g1', name: SHOP, business_name: SHOP, user_id: 'vendor-g', status: 'approved', phone: '233500000009', bot_type: 'grocery', min_order_amount: 30 }],
    menus: products,
    business_settings: [{ business_name: SHOP, is_open: true, delivery_fee: 10 }],
    bot_settings: [],
    customers: phones.map((p, i) => ({ id: 'gc' + i, phone: wa(p), full_name: 'Esi Test', first_name: 'Esi', registered_at: '2026-01-01T00:00:00.000Z' })),
    customer_sessions: [], orders: [], carts: [], conversation_history: [], processed_messages: [],
  },
  users: { 'g-token': { id: 'vendor-g', email: 'g@test', aud: 'authenticated', role: 'authenticated' } },
  aiReply: fakeAI,
  photoText: '',
  async run(t) {
    let n = 0;
    const P = () => phones[n++];
    const sess = p => t.db.customer_sessions.find(s => s.customer_phone === wa(p)) || {};
    const cart = p => (sess(p).cart || []).map(i => `${i.quantity}x ${i.item_name}`).join(', ');
    const orders = p => t.db.orders.filter(o => o.customer_phone === wa(p));
    const lastBot = p => {
      for (let i = t.log.length - 1; i >= 0; i--) {
        const e = t.log[i];
        if (e.kind === 'in' && e.from === p) return '';
        if (e.kind !== 'meta' || !e.body || e.body.to !== p) continue;
        const b = e.body;
        if (b.type === 'text') return b.text.body;
        if (b.type === 'interactive') {
          const it = b.interactive;
          const opts = it.type === 'button' ? it.action.buttons.map(x => x.reply.title) : it.type === 'list' ? it.action.sections.flatMap(s => s.rows.map(r => r.title)) : [];
          return `${it.body && it.body.text} [${opts.join(' / ')}]`;
        }
      }
      return '';
    };
    const results = [];
    const check = (name, ok, detail) => {
      results.push(ok);
      t.note(`CHECK ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  -- ' + detail}`);
    };
    const start = async p => { await t.text(p, 'hi'); await t.text(p, 'menu'); };

    let p = P(); t.note('browsing a big catalogue');
    await start(p);
    check('menu opens sections, not one huge list', /Pick a section/.test(lastBot(p)) && /Breakfast \/ Rice & Grains \/ Drinks \/ Household/.test(lastBot(p)), lastBot(p));
    check('grocery wording', /Adom Provisions — Products/.test(lastBot(p)), lastBot(p));
    await t.choose(p, /^Drinks$/);
    check('section shows 9 items and More', /\*Drinks\*/.test(lastBot(p)) && (lastBot(p).match(/ \/ /g) || []).length === 9 && /More/.test(lastBot(p)), lastBot(p));
    await t.choose(p, /More/);
    check('More opens page 2', /page 2/.test(lastBot(p)) && /Yoghurt 500ml/.test(lastBot(p)), lastBot(p));
    await t.choose(p, /Yoghurt/);
    check('item from page 2 asks quantity', /How many Yoghurt 500ml/.test(lastBot(p)), lastBot(p));
    await t.text(p, '2'); await t.choose(p, /no thanks/i);
    await t.text(p, 'household');
    check('typed section name opens it', /\*Household\*/.test(lastBot(p)), lastBot(p));

    p = P(); t.note('typed shopping lists, sizes, dozens');
    await start(p);
    await t.text(p, '2 milk, a dozen eggs, 1 rice 5kg');
    check('list with size and dozen', cart(p) === '2x Milk 1L, 12x Eggs, 1x Rice 5kg', cart(p));
    await t.choose(p, /no thanks/i);
    await t.text(p, '5kg rice');
    check('"5kg rice" (size first) found', /How many Rice 5kg/.test(lastBot(p)), lastBot(p));
    await t.text(p, '1');
    await t.choose(p, /no thanks/i);
    await t.text(p, 'rice');
    check('"rice" asks which size', /Which one/.test(lastBot(p)) && /Rice 5kg/.test(lastBot(p)) && /Rice 25kg/.test(lastBot(p)), lastBot(p));
    await t.text(p, '3 voltic 1.5l');
    check('size with decimal', /3x Voltic Water 1.5L/.test(cart(p)), cart(p));

    p = P(); t.note('minimum order');
    await start(p); await t.text(p, '1 bread'); await t.choose(p, /no thanks/i); await t.text(p, 'checkout');
    check('below minimum is refused with the gap', /minimum order/.test(lastBot(p)) && /add GHS 15\.00 more/.test(lastBot(p)), lastBot(p));

    p = P(); t.note('out-of-stock preference and order');
    await start(p); await t.text(p, '2 milk and 1 sugar'); await t.choose(p, /add note/i);
    check('grocery note prompt', /preferred brand/.test(lastBot(p)), lastBot(p));
    await t.text(p, 'Peak milk please');
    await t.text(p, 'checkout'); await t.choose(p, /confirm/i);
    check('asks about out-of-stock items', /out of stock/.test(lastBot(p)) && /Similar item/.test(lastBot(p)), lastBot(p));
    await t.text(p, 'just skip it');
    check('typed choice continues to delivery', /Pickup/.test(lastBot(p)) && sess(p).phase === 'delivery_type', lastBot(p));
    await t.choose(p, /pickup/i); await t.choose(p, /pay on/i); await t.choose(p, /same as whatsapp/i);
    const o = orders(p)[0] || {};
    check('order keeps note and stock preference', o.special_instructions === 'Milk 1L, Sugar 1kg: Peak milk please; If out of stock: skip the item', o.special_instructions);
    await t.call('vendor marks preparing', 'POST', '/whatsapp/notify', { json: { customerPhone: wa(p), orderId: o.id, status: 'preparing', deliveryType: 'pickup' }, headers: { authorization: 'Bearer g-token' } });
    check('status wording for groceries', /being packed/.test(lastBot(p)), lastBot(p));
    o.status = 'delivered';
    o.delivered_at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    o.feedback_prompt_sent_at = null;
    const jobs = require(require('path').join(process.cwd(), 'services/automationJobs'));
    await jobs.runFeedbackPrompts();
    await t.idle();
    check('rating asks about the order, not one item', /How was your order from \*Adom Provisions\*/.test(lastBot(p)), lastBot(p));

    p = P(); t.note('photo of a shopping list');
    await start(p);
    self.photoText = '2 Milk 1L\n1 Sugar 1kg';
    await t.photo(p, 'img-1');
    check('photo list read and added', /I read your list/.test(t.log.filter(e => e.kind === 'meta' && e.body && e.body.to === p && e.body.type === 'text').map(e => e.body.text.body).join('|')) && cart(p) === '2x Milk 1L, 1x Sugar 1kg', cart(p));
    self.photoText = 'NOT_A_LIST';
    await t.photo(p, 'img-2');
    check('other photos get a friendly reply', /I can read shopping lists from photos/.test(lastBot(p)), lastBot(p));

    p = P(); t.note('AI with a big catalogue');
    await start(p); await t.text(p, 'do you have something for washing clothes?');
    const m = lastBot(p).match(/listed=(\d+) shortlist=(\w+) grocery=(\w+)/);
    check('AI gets a shortlist and knows it is a grocery shop', m && +m[1] <= 40 && m[2] === 'true' && m[3] === 'true', lastBot(p));

    t.note(`SUMMARY ${results.filter(Boolean).length}/${results.length} checks passed`);
  },
};
