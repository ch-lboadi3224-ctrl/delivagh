// Conversation-quality checks: realistic customer messages, with pass/fail checks.
// Usage: node test/e2e/harness.js . out.json test/e2e/conversation.js && node test/e2e/show.js out.json
// Lines starting with "CHECK FAIL" mean a regression. The AI is faked: it answers with the
// intent a sensible model would give, so these checks test how the bot uses the AI, not the model.
const wa = n => 'whatsapp:+' + n;
const phones = Array.from({ length: 60 }, (_, i) => '2332400002' + String(i).padStart(2, '0'));

// Fake AI: the intent for each customer message the bot sends to the AI.
const INTENTS = {
  'thanks': { action: 'answer', reply: "You're welcome! 😊" },
  'do you deliver to tarkwa?': { action: 'answer', reply: 'The vendor will confirm whether they deliver to Tarkwa.' },
  'are you open now?': { action: 'answer', reply: "Yes, we're taking orders now." },
  'ok place it, i will pay cash at pickup': { action: 'checkout' },
  'remove the kelewele': { action: 'remove', items: [{ name: 'Kelewele' }] },
  'make the jollof 3': { action: 'set_quantity', items: [{ name: 'Jollof Rice', qty: 3 }] },
  'no pepper on the jollof o': { action: 'note', note: 'no pepper on the jollof' },
  'same as last time': { action: 'reorder' },
  'do you have pizza?': { action: 'answer', reply: "Sorry, we don't have pizza. Try our Jollof Rice or Fried Rice!" },
  'i fit get 2 pizza and one jolllof': { action: 'add', items: [{ name: 'Pizza', qty: 2 }, { name: 'jollof rice', qty: 1 }] },
  'is the waakye spicy': { action: 'answer', reply: 'It comes with shito on the side, so you control the heat.' },
  'my name is kofi and i am allergic to groundnuts': { action: 'note', note: 'allergic to groundnuts' },
  'raw tokens please': 'Got it!\nCART_UPDATE:{"items":[{"name":"Jollof Rice","price":30,"qty":2}]}',
  'change the waakye to fried rice': { action: 'swap', items: [{ name: 'Waakye' }, { name: 'Fried Rice' }] },
  'add 2 sobolo and remove the kelewele': { action: 'add', items: [{ name: 'Sobolo', qty: 2 }], remove: [{ name: 'Kelewele' }] },
  'i want to talk to a person': { action: 'contact_vendor', reply: "Sorry about that. Someone will call you back shortly." },
  'where is your shop?': { action: 'answer', reply: 'Please hold while we check and get back to you shortly.' },
};
let lastSystemPrompt = '';
function fakeAI(msgs) {
  const system = msgs.find(m => m.role === 'system')?.content || '';
  lastSystemPrompt = system;
  const user = String(msgs.find(m => m.role === 'user')?.content || '').trim().toLowerCase();
  if (user === 'what did i just tell you?') {
    const remembers = /Customer: my name is Kofi and I am allergic to groundnuts/.test(system);
    return JSON.stringify({ action: 'answer', reply: remembers ? 'You told me you are allergic to groundnuts.' : 'I do not know.' });
  }
  const intent = INTENTS[user];
  if (intent === undefined) return JSON.stringify({ action: 'answer', reply: 'AI-ANSWER' });
  return typeof intent === 'string' ? intent : JSON.stringify(intent);
}

const self = module.exports = {
  seed: {
    registered_businesses: [{ id: 'b1', business_name: 'Mama Kitchen', phone: '233500000001', active: true }],
    businesses: [{ id: 'b1', name: 'Mama Kitchen', business_name: 'Mama Kitchen', user_id: 'vendor-1', status: 'approved', phone: '233500000001', contact_number: '0500000001' }],
    menus: [
      ['Jollof Rice', 30], ['Fried Rice', 30], ['Waakye', 25], ['Banku & Tilapia', 45],
      ['Indomie Noodles', 20], ['Kelewele', 15], ['Okro Stew', 35], ['Sobolo', 8],
    ].map(([n, p], i) => ({ id: 'm' + i, business_name: 'Mama Kitchen', item_name: n, item_price: p, item_description: '', available: true })),
    business_settings: [{ business_name: 'Mama Kitchen', is_open: true, delivery_fee: 5 }],
    bot_settings: [],
    customers: phones.map((p, i) => ({ id: 'c' + i, phone: wa(p), full_name: 'Kofi Test', first_name: 'Kofi', registered_at: '2026-01-01T00:00:00.000Z' })),
    customer_sessions: [], orders: [], carts: [], conversation_history: [], processed_messages: [],
  },
  users: { 'vendor-token': { id: 'vendor-1', email: 'v@test', aud: 'authenticated', role: 'authenticated' } },
  aiReply: fakeAI,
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
    const toCheckout = async p => {
      await start(p); await t.choose(p, /Waakye/); await t.text(p, '1'); await t.choose(p, /no thanks/i);
      await t.text(p, 'checkout');
    };

    let p = P(); t.note('several items in one sentence');
    await start(p); await t.text(p, 'I want 2 jollof rice and 1 kelewele');
    check('both items added with quantities', cart(p) === '2x Jollof Rice, 1x Kelewele', cart(p));

    p = P(); t.note('partial name and typo');
    await start(p); await t.text(p, 'can I get jollof');
    check('"jollof" asks quantity for Jollof Rice', /How many Jollof Rice/.test(lastBot(p)), lastBot(p));
    await t.text(p, '2');
    await t.text(p, 'jolof rice x1 pls');
    check('typo "jolof" understood', cart(p) === '3x Jollof Rice', cart(p));

    for (const [word, bad] of [['ok', /Okro/], ['no', /Noodles/]]) {
      p = P(); t.note(`short reply "${word}" while browsing`);
      await start(p); await t.text(p, word);
      check(`"${word}" does not open a menu item`, !bad.test(lastBot(p)) && sess(p).phase !== 'item_qty', lastBot(p));
    }

    p = P(); t.note('"rice" is ambiguous');
    await start(p); await t.text(p, '2 rice');
    check('asks which rice', /Which one/.test(lastBot(p)) && /Jollof Rice/.test(lastBot(p)) && /Fried Rice/.test(lastBot(p)), lastBot(p));
    await t.choose(p, /Fried Rice/);
    check('choice keeps the quantity', cart(p) === '2x Fried Rice', cart(p));

    p = P(); t.note('changing mind at "How many?"');
    await start(p); await t.choose(p, /Jollof/); await t.text(p, 'none, I changed my mind');
    check('"none" does not add an item', cart(p) === '' && sess(p).phase === 'browsing', cart(p) + ' / ' + sess(p).phase);
    p = P(); await start(p); await t.choose(p, /Jollof/); await t.text(p, 'menu');
    check('"menu" at quantity shows the menu', /Menu/.test(lastBot(p)), lastBot(p));
    await t.choose(p, /Waakye/);
    check('another item at quantity switches item', /How many Waakye/.test(lastBot(p)), lastBot(p));
    await t.text(p, '24');
    check('24 accepted', cart(p) === '24x Waakye', cart(p));
    p = P(); await start(p); await t.choose(p, /Sobolo/); await t.text(p, 'is it cold?');
    check('question at quantity is answered and quantity re-asked', /AI-ANSWER/.test(lastBot(p)) && /How many Sobolo/.test(lastBot(p)), lastBot(p));
    await t.text(p, 'abc');
    check('unclear reply keeps the quantity question', /How many Sobolo/.test(lastBot(p)) && /type \*menu\*/.test(lastBot(p)), lastBot(p));
    await t.text(p, '0');
    check('0 is refused', /from 1 to 50/.test(lastBot(p)), lastBot(p));
    await t.text(p, '3');
    check('number after unclear reply still adds the item', cart(p) === '3x Sobolo', cart(p));

    p = P(); t.note('typing "yes" at Confirm');
    await toCheckout(p); await t.text(p, 'yes');
    check('"yes" confirms', /Pickup/.test(lastBot(p)) && sess(p).phase === 'delivery_type', lastBot(p));

    p = P(); t.note('typing "momo" then the number');
    await toCheckout(p); await t.choose(p, /confirm/i); await t.choose(p, /pickup/i);
    await t.text(p, 'momo'); await t.text(p, '0241234567');
    check('typed MoMo number accepted', sess(p).momo_number === '0241234567' && sess(p).phase === 'contact_phone', JSON.stringify([sess(p).momo_number, sess(p).phase]));
    await t.text(p, 'same as momo');
    check('typed "same as momo" places order', orders(p).length === 1 && orders(p)[0].contact_phone === '0241234567', JSON.stringify(orders(p)));

    p = P(); t.note('typing a phone number at the contact buttons');
    await toCheckout(p); await t.choose(p, /confirm/i); await t.choose(p, /pickup/i); await t.choose(p, /pay on/i);
    await t.text(p, 'call me on 055 123 4567');
    check('typed contact number places order', orders(p).length === 1 && orders(p)[0].contact_phone === '0551234567', JSON.stringify(orders(p).map(o => o.contact_phone)));

    p = P(); t.note('typing "cash" places nothing until the contact number is given');
    await toCheckout(p); await t.choose(p, /confirm/i); await t.choose(p, /pickup/i); await t.text(p, 'cash');
    check('"cash" asks for contact number', /call you on/.test(lastBot(p)) && orders(p).length === 0, lastBot(p));

    p = P(); t.note('question at the address step');
    await toCheckout(p); await t.choose(p, /confirm/i); await t.choose(p, /delivery/i);
    await t.text(p, 'how much is delivery to Tarkwa?');
    check('question not saved as address', !sess(p).delivery_address && /GHS 5\.00/.test(lastBot(p)) && /delivery address/.test(lastBot(p)), lastBot(p));
    await t.text(p, 'Tarkwa, UMaT main gate');
    check('real address accepted', sess(p).delivery_address === 'Tarkwa, UMaT main gate', sess(p).delivery_address);

    p = P(); t.note('cancel during checkout');
    await toCheckout(p); await t.choose(p, /confirm/i); await t.text(p, 'cancel');
    check('cancel asks to confirm', /cancel and clear your cart/.test(lastBot(p)), lastBot(p));
    await t.choose(p, /no, keep/i);
    check('"keep it" keeps the cart', cart(p) === '1x Waakye', cart(p));

    p = P(); t.note('"hello" with items in the cart');
    await start(p); await t.text(p, '2 jollof'); await t.choose(p, /no thanks/i); await t.text(p, 'hello');
    check('cart kept and offered', cart(p) === '2x Jollof Rice' && /still have/.test(lastBot(p)), cart(p) + ' / ' + lastBot(p));
    await t.choose(p, /checkout/i);
    check('Checkout button goes to summary', /Order summary/.test(lastBot(p)), lastBot(p));

    p = P(); t.note('notes on several items');
    await start(p); await t.choose(p, /Jollof/); await t.text(p, '1'); await t.choose(p, /add note/i); await t.text(p, 'no pepper please');
    await t.text(p, '1 kelewele'); await t.choose(p, /no thanks/i);
    await t.text(p, 'checkout'); await t.choose(p, /confirm/i); await t.choose(p, /pickup/i); await t.choose(p, /pay on/i); await t.choose(p, /same as whatsapp/i);
    const o = orders(p)[0] || {};
    check('first note survives "No thanks" later', o.special_instructions === 'Jollof Rice: no pepper please', o.special_instructions);
    check('confirmation has no broken emoji', !/�/.test(lastBot(p)), lastBot(p));

    p = P(); t.note('common questions');
    await start(p);
    await t.text(p, 'how much is waakye?');
    check('price answered', /Waakye — GHS 25\.00/.test(lastBot(p)) && sess(p).phase !== 'item_qty', lastBot(p));
    await t.text(p, 'do you deliver to Tarkwa?');
    check('delivery-area question answered by AI', /Tarkwa/.test(lastBot(p)), lastBot(p));
    await t.text(p, 'are you open now?');
    check('open question answered', /taking orders/.test(lastBot(p)), lastBot(p));
    await t.text(p, 'where is my order');
    check('order status', /no active orders/.test(lastBot(p)), lastBot(p));
    await t.text(p, 'do you have pizza?');
    check('item not on menu', /don't have pizza/.test(lastBot(p)), lastBot(p));

    p = P(); t.note('Pidgin with quantity after the item');
    await start(p); await t.text(p, 'abeg give me waakye two');
    check('"waakye two" = 2 Waakye', cart(p) === '2x Waakye', cart(p));

    p = P(); t.note('AI-driven cart changes');
    await start(p); await t.text(p, '2 jollof and 1 kelewele'); await t.choose(p, /no thanks/i);
    await t.text(p, 'remove the kelewele');
    check('remove item', cart(p) === '2x Jollof Rice', cart(p));
    await t.text(p, 'make the jollof 3');
    check('set quantity', cart(p) === '3x Jollof Rice', cart(p));
    await t.text(p, 'no pepper on the jollof o');
    check('note from free text', /no pepper/.test(sess(p).special_instructions || ''), sess(p).special_instructions);
    await t.text(p, 'I fit get 2 pizza and one jolllof');
    check('unknown item refused, known item added', /don't have Pizza/.test(lastBot(p)) && cart(p) === '4x Jollof Rice', lastBot(p) + ' / ' + cart(p));
    await t.text(p, 'ok place it, I will pay cash at pickup');
    check('AI checkout goes to the real summary, no fake "order placed"', /Order summary/.test(lastBot(p)) && orders(p).length === 0, lastBot(p));

    p = P(); t.note('AI output that breaks the rules');
    await start(p); await t.text(p, 'raw tokens please');
    check('raw tokens never reach the customer', !/CART_UPDATE|ORDER:/.test(lastBot(p)) && cart(p) === '', lastBot(p));

    p = P(); t.note('AI memory');
    await start(p); await t.text(p, 'my name is Kofi and I am allergic to groundnuts'); await t.text(p, 'what did I just tell you?');
    check('AI sees earlier messages', /allergic/.test(lastBot(p)), lastBot(p));

    p = P(); t.note('reorder by text');
    t.db.orders.push({ id: 'old-1', customer_phone: wa(p), customer_name: 'Kofi Test', business_name: 'Mama Kitchen', items: '2x Waakye - GHS 50.00', total_amount: 50, status: 'delivered', created_at: '2026-01-02T00:00:00.000Z' });
    await t.text(p, 'hi'); await t.choose(p, /no, see menu/i); await t.text(p, 'same as last time');
    check('"same as last time" rebuilds the order', cart(p) === '2x Waakye' && /Order summary/.test(lastBot(p)), cart(p) + ' / ' + lastBot(p));

    p = P(); t.note('AI unavailable');
    self.aiReply = () => 'not json at all';
    await start(p); await t.text(p, 'hmm let me think about it');
    check('friendly fallback when AI output is unusable', /didn't catch that/.test(lastBot(p)), lastBot(p));
    self.aiReply = fakeAI;

    t.note('rating after delivery');
    const jobs = require(require('path').join(process.cwd(), 'services/automationJobs'));
    const delivered = (phone, id) => t.db.orders.push({
      id, customer_phone: wa(phone), customer_name: 'Kofi Test', business_name: 'Mama Kitchen', items: '1x Waakye - GHS 25.00',
      total_amount: 25, status: 'delivered', delivered_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      feedback_prompt_sent_at: null, rating: null, awaiting_feedback_comment: false, created_at: '2026-01-03T00:00:00.000Z',
    });
    const rateA = P();
    const rateB = P();
    delivered(rateA, 'rate-a');
    delivered(rateB, 'rate-b');
    await jobs.runFeedbackPrompts();
    await t.idle();
    check('rating question sent 30+ min after delivery', /rating from \*1\* to \*5\*/.test(lastBot(rateA)), lastBot(rateA));
    await jobs.runFeedbackPrompts();
    await t.idle();
    check('rating question sent only once', t.log.filter(e => e.kind === 'meta' && e.body && e.body.to === rateA && /rating from/.test(e.body.text?.body || '')).length === 1, 'sent twice');
    await t.text(rateA, '4');
    check('rating reply accepted', /4\/5/.test(lastBot(rateA)) && t.db.orders.find(o => o.id === 'rate-a').rating === 4, lastBot(rateA));
    await t.text(rateA, 'less pepper next time please');
    const ra = t.db.orders.find(o => o.id === 'rate-a');
    check('comment saved', ra.feedback_comment === 'less pepper next time please' && /saved your note/.test(lastBot(rateA)), JSON.stringify([ra.feedback_comment, lastBot(rateA)]));
    await t.text(rateA, 'hi'); await t.choose(rateA, /no, see menu/i); await t.text(rateA, 'menu');
    await t.choose(rateA, /Sobolo/); await t.text(rateA, '5');
    check('later "5" is a quantity, not a rating', cart(rateA) === '5x Sobolo', cart(rateA));
    await t.text(rateB, '2');
    await t.text(rateB, 'hi');
    const rb = t.db.orders.find(o => o.id === 'rate-b');
    check('"hi" after rating is not saved as a comment', rb.rating === 2 && !rb.feedback_comment && rb.awaiting_feedback_comment === false && !/saved your note/.test(lastBot(rateB)), JSON.stringify([rb.feedback_comment, lastBot(rateB)]));

    t.note('voice notes, locations and other media');
    p = P();
    await start(p);
    self.transcript = '2 jollof and 1 kelewele';
    await t.voice(p, 'voice-1');
    const heard = t.log.filter(e => e.kind === 'meta' && e.body && e.body.to === p && /I heard/.test(e.body.text?.body || '')).length;
    check('voice note transcribed and ordered', heard === 1 && cart(p) === '2x Jollof Rice, 1x Kelewele', cart(p));
    self.transcript = '';
    await t.voice(p, 'voice-2');
    check('silent voice note gets a reply', /couldn't hear anything/.test(lastBot(p)), lastBot(p));
    await t.choose(p, /no thanks/i);
    await t.raw(p, { type: 'document', document: { id: 'doc-1' } });
    check('document gets a polite reply', /only read text, voice notes, photos and locations/.test(lastBot(p)), lastBot(p));
    const before = t.log.length;
    await t.raw(p, { type: 'sticker', sticker: { id: 'st-1' } });
    check('sticker gets no reply', !t.log.slice(before).some(e => e.kind === 'meta' && e.body && e.body.to === p && e.body.type), 'replied');
    await t.text(p, 'checkout'); await t.choose(p, /confirm/i); await t.choose(p, /delivery/i);
    await t.location(p, 5.6037, -0.187, 'Osu Oxford Street');
    check('location pin accepted as address', /Osu Oxford Street/.test(sess(p).delivery_address || '') && /maps\.google\.com/.test(sess(p).delivery_address) && sess(p).phase === 'payment_method', sess(p).delivery_address);
    p = P(); await toCheckout(p); await t.choose(p, /confirm/i);
    await t.location(p, 5.6, -0.18, 'UMaT gate');
    check('location at pickup/delivery choice means delivery there', sess(p).delivery_type === 'delivery' && /UMaT gate/.test(sess(p).delivery_address || ''), JSON.stringify([sess(p).delivery_type, sess(p).delivery_address]));
    p = P(); await start(p); await t.choose(p, /Sobolo/);
    await t.location(p, 5.6, -0.18, 'Home');
    check('location at quantity is not read as a number', cart(p) === '' && sess(p).phase === 'item_qty' && /Thanks for the location/.test(lastBot(p)), cart(p) + ' / ' + lastBot(p));

    t.note('second order while one is being prepared; cancelling only before preparing');
    p = P();
    t.db.orders.push({ id: 'prep-1', customer_phone: wa(p), customer_name: 'Kofi Test', business_name: 'Mama Kitchen', items: '1x Waakye - GHS 25.00', total_amount: 25, status: 'preparing', payment_status: 'unpaid', created_at: new Date().toISOString() });
    await t.text(p, 'hi'); await t.choose(p, /no, see menu/i); await t.text(p, '1 waakye');
    check('adding shows the whole cart', /Your cart/.test(lastBot(p)) && /1x Waakye - GHS 25\.00/.test(lastBot(p)) && /Total: GHS 25\.00/.test(lastBot(p)), lastBot(p));
    await t.choose(p, /no thanks/i); await t.text(p, 'cancel');
    check('too late once preparing, with vendor contact', /too late to cancel/.test(lastBot(p)) && /contact \*Mama Kitchen\* on \*\d+\*/.test(lastBot(p)) && /clear your cart/.test(lastBot(p)), lastBot(p));
    check('order untouched by "cancel"', t.db.orders.find(o => o.id === 'prep-1').status === 'preparing', t.db.orders.find(o => o.id === 'prep-1').status);
    await t.choose(p, /keep cart/i);
    check('cart kept', cart(p) === '1x Waakye', cart(p));
    await t.text(p, 'status');
    check('status shows order number and money with 2 decimals', /Order #PREP-1: \*PREPARING\*/.test(lastBot(p)) && /Total: GHS 25\.00/.test(lastBot(p)), lastBot(p));
    await t.text(p, 'checkout');
    check('can check out a second order', /Order summary/.test(lastBot(p)) && /new, separate order/.test(lastBot(p)), lastBot(p));
    t.db.orders.find(o => o.id === 'prep-1').status = 'confirmed';
    await t.text(p, 'cancel');
    check('confirmed order can still be cancelled', /What would you like to cancel/.test(lastBot(p)), lastBot(p));
    await t.choose(p, /cancel order/i);
    check('order cancelled, cart kept', t.db.orders.find(o => o.id === 'prep-1').status === 'cancelled' && cart(p) === '1x Waakye', t.db.orders.find(o => o.id === 'prep-1').status + ' / ' + cart(p));
    t.db.orders.find(o => o.id === 'prep-1').status = 'delivered';

    t.note('closed shop and single-shop greeting');
    const stranger = '233249999901';
    t.db.business_settings[0].is_open = false;
    await t.text(stranger, 'hi');
    check('new customer told the shop is closed', /currently closed/.test(lastBot(stranger)), lastBot(stranger));
    t.db.business_settings[0].is_open = true;
    p = P(); await start(p); await t.text(p, 'hello');
    check('greeting goes straight to the shop (no one-button picker)', !/select a business/.test(lastBot(p)) && /Welcome back/.test(lastBot(p)), lastBot(p));

    t.note('backup sign-up and numbered lists when buttons fail');
    const newbie = '233249999902';
    await t.text(newbie, 'hi');
    await t.text(newbie, '2 waakye');
    t.failInteractive(true);
    await t.text(newbie, 'No thanks');
    await t.text(newbie, 'checkout');
    check('name asked when the sign-up form fails', /full name/.test(lastBot(newbie)), lastBot(newbie));
    await t.text(newbie, 'my name is Ama Mensah');
    const ama = t.db.customers.find(c => c.phone === wa(newbie)) || {};
    check('typed name saved as an account', ama.full_name === 'Ama Mensah' && /Welcome, Ama/.test(lastBot(newbie)) && /1\. Confirm Order/.test(lastBot(newbie)), JSON.stringify(ama) + ' / ' + lastBot(newbie));
    await t.text(newbie, '1');
    check('"1" picks the first numbered option', /1\. Pickup/.test(lastBot(newbie)), lastBot(newbie));
    await t.text(newbie, '1'); await t.text(newbie, '2'); await t.text(newbie, '1');
    t.failInteractive(false);
    check('order placed using numbered replies only', orders(newbie).length === 1 && orders(newbie)[0].delivery_type === 'pickup', JSON.stringify(orders(newbie).map(o => [o.delivery_type, o.payment_method])));

    t.note('found by the stress test');
    p = P(); await start(p); await t.text(p, '2 waakye'); await t.text(p, 'No thanks');
    check('typed "No thanks" works like the button', /No problem!/.test(lastBot(p)) && !t.log.slice(-6).some(e => e.kind === 'ai'), lastBot(p));
    await t.text(p, 'change the waakye to fried rice');
    check('swap replaces the item', cart(p) === '2x Fried Rice', cart(p));
    await t.text(p, 'how much will everything cost with delivery?');
    check('delivery question gives the full total', /total with delivery is \*GHS 65\.00\*/.test(lastBot(p)), lastBot(p));
    await t.text(p, '1 kelewele'); await t.choose(p, /no thanks/i);
    await t.text(p, 'add 2 sobolo and remove the kelewele');
    check('add and remove in one message', cart(p) === '2x Fried Rice, 2x Sobolo' && /Removed Kelewele/.test(lastBot(p)), cart(p) + ' / ' + lastBot(p));
    await t.choose(p, /no thanks/i); await t.text(p, 'checkout');
    await t.text(p, 'wait, add one kelewele too');
    check('item named at the summary is added', /Kelewele/.test(cart(p)), cart(p) + ' / ' + lastBot(p));

    p = P(); await start(p);
    await t.text(p, '🍚🍗🔥');
    check('emojis alone are not an order', !cart(p) && /Tell me what you'd like/.test(lastBot(p)), cart(p) + ' / ' + lastBot(p));
    await t.text(p, '1');
    check('a lone number is not guessed', !cart(p) && /1 of what/.test(lastBot(p)), cart(p) + ' / ' + lastBot(p));
    await t.text(p, 'I want to talk to a person');
    check('person request: vendor contact, no promise', /contact \*Mama Kitchen\* on \*\d+\*/.test(lastBot(p)) && !/shortly|call you/i.test(lastBot(p)), lastBot(p));
    await t.text(p, 'where is your shop?');
    check('promise in an answer replaced by vendor contact', /contact \*Mama Kitchen\*/.test(lastBot(p)) && !/get back|hold/i.test(lastBot(p)), lastBot(p));

    t.note('shop closes during checkout');
    p = P(); await start(p); await t.text(p, '1 waakye'); await t.choose(p, /no thanks/i);
    await t.text(p, 'checkout'); await t.choose(p, /confirm/i); await t.choose(p, /pickup/i); await t.choose(p, /pay on/i);
    t.db.business_settings[0].is_open = false;
    await t.choose(p, /same as whatsapp/i);
    check('no order while closed, cart kept', orders(p).length === 0 && /closed right now/.test(lastBot(p)) && cart(p) === '1x Waakye', orders(p).length + ' / ' + cart(p) + ' / ' + lastBot(p));
    await t.text(p, 'checkout');
    check('checkout refused while closed', /closed right now/.test(lastBot(p)), lastBot(p));
    t.db.business_settings[0].is_open = true;

    t.note('admin dashboard fixes');
    // Notify goes to the order's customer, whatever phone the request names
    p = P(); const victim = P();
    await start(p); await t.text(p, '1 waakye'); await t.choose(p, /no thanks/i);
    await t.text(p, 'checkout'); await t.choose(p, /confirm/i); await t.choose(p, /pickup/i); await t.choose(p, /pay on/i); await t.choose(p, /same as whatsapp/i);
    const placed = orders(p)[0];
    check('order placed for notify test', !!placed, lastBot(p));
    const beforeNotify = t.log.length;
    const r = await t.call('notify with a forged phone', 'POST', '/whatsapp/notify', {
      headers: { authorization: 'Bearer vendor-token' },
      json: { orderId: placed && placed.id, status: 'ready', customerPhone: wa(victim), deliveryType: 'delivery' },
    });
    const sentTo = t.log.slice(beforeNotify).filter(e => e.kind === 'meta' && e.body && e.body.to).map(e => e.body.to);
    check('notify ignores the phone in the request', r.status === 200 && sentTo.length === 1 && sentTo[0] === p, r.status + ' ' + JSON.stringify(sentTo));
    check('notify uses the order delivery type', /READY for pickup/.test(lastBot(p)), lastBot(p));

    // A shop suspended after the customer picked it can't take the order
    p = P(); await start(p); await t.text(p, '1 waakye'); await t.choose(p, /no thanks/i);
    t.db.businesses[0].status = 'suspended';
    await t.text(p, 'checkout');
    check('suspended shop: checkout refused', /isn't taking orders/.test(lastBot(p)) && orders(p).length === 0, lastBot(p));
    t.db.businesses[0].status = 'approved';
    await t.text(p, 'checkout'); await t.choose(p, /confirm/i); await t.choose(p, /pickup/i); await t.choose(p, /pay on/i);
    t.db.businesses[0].status = 'suspended';
    await t.choose(p, /same as whatsapp/i);
    check('suspended shop: no order at the last step', orders(p).length === 0 && /isn't taking orders/.test(lastBot(p)), orders(p).length + ' / ' + lastBot(p));
    t.db.businesses[0].status = 'approved';

    // Delivery areas, location and vendor rules reach the AI; learnings no longer do
    Object.assign(t.db.businesses[0], { delivery_zones: 'Osu, Labone', bot_location: 'Opposite Osu Castle', bot_boundaries: 'Never talk about politics' });
    t.db.bot_learnings = [{ id: 'l1', business_name: 'Mama Kitchen', status: 'approved', approved: true, question: 'LEARNING-Q', answer: 'LEARNING-A', learning: 'LEARNING-X' }];
    p = P(); await start(p); await t.text(p, 'do you deliver to tarkwa?');
    check('prompt has delivery areas, location and vendor rules', /DELIVERY AREAS: Osu, Labone/.test(lastSystemPrompt) && /SHOP LOCATION \/ PICKUP: Opposite Osu Castle/.test(lastSystemPrompt) && /Never talk about politics/.test(lastSystemPrompt), lastSystemPrompt.slice(0, 600));
    check('learnings are not in the prompt', !/LEARNING-|LEARNED FROM/.test(lastSystemPrompt), 'learning text found');
    for (const k of ['delivery_zones', 'bot_location', 'bot_boundaries']) delete t.db.businesses[0][k];

    t.note(`SUMMARY ${results.filter(Boolean).length}/${results.length} checks passed`);
  },
};
