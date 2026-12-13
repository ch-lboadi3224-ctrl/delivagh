// Two weeks of made-up history for the demo shops, so the vendor dashboard has
// something to show (`npm run demo:dashboard`). Everything here is fake.
const { SHOPS } = require('./seed');

const CUSTOMERS = [
    ['Kofi Mensah', '233241000001'], ['Abena Owusu', '233241000002'], ['Yaw Boateng', '233241000003'],
    ['Akosua Asante', '233241000004'], ['Kwame Adjei', '233241000005'], ['Efua Mensah', '233241000006'],
    ['Nana Ama Darko', '233241000007'], ['Kojo Appiah', '233241000008'],
];
// Same rows as migrations/2026-12-05_multi_tenant_assistant.sql.
const PLANS = [
    { id: 'starter', name: 'Starter', price_ghs: 100, modules: { sales: true, support: true }, description: 'Sales and customer support' },
    { id: 'business', name: 'Business', price_ghs: 200, modules: { sales: true, support: true, bookings: true, bookkeeping: true }, description: 'Adds bookings and bookkeeping' },
    { id: 'growth', name: 'Growth', price_ghs: 300, modules: { sales: true, support: true, bookings: true, bookkeeping: true, marketing: true }, description: 'Adds follow-ups, marketing and broadcasts' },
];
const PLACES = ['Bantama', 'Adum', 'Asafo', 'Ahodwo', 'Kejetia'];

// A small seeded random, so every restart shows the same history.
function rng(seed) {
    let s = seed;
    return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

function buildHistory(now = new Date()) {
    const out = { orders: [], ledger_entries: [], bookings: [], conversations: [], messages: [], plans: PLANS };
    const rand = rng(42);
    const pick = a => a[Math.floor(rand() * a.length)];
    const iso = (daysAgo, hour, min = 0) => {
        const d = new Date(now);
        d.setUTCDate(d.getUTCDate() - daysAgo);
        d.setUTCHours(hour, min, 0, 0);
        return d.toISOString();
    };
    let n = 0;
    const id = p => `${p}-${String(++n).padStart(4, '0')}`;

    for (const shop of SHOPS) {
        const name = shop.business.name;
        const products = shop.catalogue.filter(c => !(c[4] && c[4].item_type === 'service'));
        const fee = shop.settings.delivery_fee;

        // Orders: a few a day for 14 days; today's newest still need the owner.
        for (let day = 13; day >= 0; day--) {
            const count = 2 + Math.floor(rand() * 4);
            for (let i = 0; i < count; i++) {
                const [cname, cphone] = pick(CUSTOMERS);
                const lines = [];
                let total = 0;
                for (let k = 0, m = 1 + Math.floor(rand() * 2); k < m; k++) {
                    const [item, price] = pick(products);
                    const qty = 1 + Math.floor(rand() * 2);
                    lines.push(`${qty}x ${item} - GHS ${(qty * price).toFixed(2)}`);
                    total += qty * price;
                }
                const delivery = rand() < 0.7;
                if (delivery) total += fee;
                const hour = 8 + Math.floor(rand() * 12);
                const created = iso(day, hour, Math.floor(rand() * 60));
                if (new Date(created) > now) continue;
                const fresh = day === 0 && i >= count - 2;   // the newest two today are still open
                const momo = rand() < 0.75;
                const status = fresh ? (i === count - 1 ? 'pending' : 'preparing') : (rand() < 0.08 ? 'cancelled' : 'delivered');
                const paid = status === 'delivered' || (status === 'preparing' && momo);
                const order = {
                    id: id('ord'), business_name: name, customer_name: cname, customer_phone: cphone, contact_phone: '0' + cphone.slice(3),
                    items: lines.join(', '), total_amount: total.toFixed(2), delivery_fee: delivery ? fee : 0, status,
                    payment_method: momo ? 'momo' : 'cash', payment_status: paid ? 'paid' : 'pending', momo_number: momo ? '0' + cphone.slice(3) : null,
                    delivery_type: delivery ? 'delivery' : 'pickup', delivery_address: delivery ? `Near ${pick(PLACES)} market` : null,
                    platform_fee: paid ? +(total * 0.02).toFixed(2) : null, rating: status === 'delivered' && rand() < 0.4 ? 4 + Math.round(rand()) : null,
                    created_at: created,
                };
                out.orders.push(order);
                if (paid) {
                    out.ledger_entries.push({
                        id: id('led'), business_name: name, kind: 'sale', amount: +total.toFixed(2), category: 'order', description: order.items,
                        order_id: order.id, source: 'auto', entry_date: created.slice(0, 10), created_at: created,
                    });
                }
            }
            if (day % 3 === 1) {
                const [desc, amount, category] = pick([['Gas refill', 150, 'supplies'], ['Market stock', 420, 'stock'], ['Trotro and delivery rider', 60, 'transport'], ['ECG prepaid', 100, 'utilities']]);
                out.ledger_entries.push({
                    id: id('led'), business_name: name, kind: 'expense', amount, category, description: desc,
                    source: rand() < 0.5 ? 'whatsapp' : 'dashboard', entry_date: iso(day, 9).slice(0, 10), created_at: iso(day, 9),
                });
            }
        }

        // Bookings, for shops that take them: the next week.
        const services = shop.catalogue.filter(c => c[4] && c[4].item_type === 'service');
        for (let day = 0; services.length && day < 7; day++) {
            for (let i = 0, m = Math.floor(rand() * 3); i < m; i++) {
                const [cname, cphone] = pick(CUSTOMERS);
                const [service, price, , , extra] = pick(services);
                const start = new Date(iso(-day, 10 + i * 2 + Math.floor(rand() * 2)));
                out.bookings.push({
                    id: id('bkg'), business_name: name, customer_name: cname, customer_phone: cphone, service_name: service,
                    price, duration_minutes: extra.duration_minutes || 60, starts_at: start.toISOString(),
                    status: day === 0 && i === 0 ? 'confirmed' : pick(['confirmed', 'confirmed', 'pending']), created_at: iso(1, 12),
                });
            }
        }

        // Chats: one handed to the owner, the rest handled by the assistant.
        const talks = [
            ['human', 'Customer asked for a refund on a late delivery', [['in', 'customer', 'My food came 1 hour late and it was cold'], ['out', 'bot', "I'm sorry about that. I've asked the owner to look at it now."], ['out', 'system', 'Handed to the owner']]],
            ['bot', null, [['in', 'customer', 'Are you open on Sunday?'], ['out', 'bot', 'Yes, we open at 7:00 AM every day.']]],
            ['bot', null, [['in', 'customer', 'How much is delivery to Ahodwo?'], ['out', 'bot', `Delivery to Ahodwo is GHS ${fee}.`]]],
        ];
        talks.forEach(([status, reason, msgs], i) => {
            const [cname, cphone] = CUSTOMERS[(i + shop.key.length) % CUSTOMERS.length];
            const conv = {
                id: id('cnv'), business_name: name, customer_phone: cphone, customer_name: cname, status, handoff_reason: reason,
                last_message_at: iso(0, 0, 0), created_at: iso(i, 9),
            };
            const base = new Date(now.getTime() - (i * 95 + 12) * 60000);
            conv.last_message_at = new Date(base.getTime() + msgs.length * 60000).toISOString();
            out.conversations.push(conv);
            msgs.forEach(([direction, sender, body], k) => out.messages.push({
                id: id('msg'), conversation_id: conv.id, business_name: name, customer_phone: cphone, direction, sender, body,
                created_at: new Date(base.getTime() + (k + 1) * 60000).toISOString(),
            }));
        });
    }
    return out;
}

module.exports = { buildHistory };
