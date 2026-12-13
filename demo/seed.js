// Three demo businesses on the Claude agent: a chop bar, a pharmacy and a boutique.
// Used by `npm run demo` (in memory) and `npm run seed:demo` (writes to Supabase).
const OWNERS = {
    chopbar: '233200000101',
    pharmacy: '233200000102',
    boutique: '233200000103',
};

const SHOPS = [
    {
        key: 'chopbar',
        business: {
            id: 'demo-chopbar', name: "Auntie Ama's Kitchen", status: 'active',
            industry: 'restaurant', ai_engine: 'agent', owner_phone: OWNERS.chopbar, plan: 'business', transaction_fee_pct: 2,
            bot_name: 'Ama', bot_location: 'Adum, near Kejetia market, Kumasi', delivery_zones: 'Adum, Asafo, Bantama, Kejetia and Ahodwo',
            description: 'Home-style Ghanaian chop bar: jollof, waakye, banku, fufu. Cooked fresh every morning.', min_order_amount: 20,
        },
        settings: { is_open: true, open_time: '07:00', close_time: '22:00', delivery_fee: 10, auto_accept: true, delivery_enabled: true, pickup_enabled: true, pay_online_enabled: true, pay_directly_enabled: true },
        catalogue: [
            ['Jollof rice with chicken', 45, 'Rice', 'Smoky party jollof, fried chicken, shito and salad'],
            ['Waakye special', 35, 'Rice', 'Waakye with egg, wele, gari, spaghetti and shito'],
            ['Banku and grilled tilapia', 70, 'Swallow', 'Whole tilapia with pepper and onions'],
            ['Fufu with light soup and goat meat', 60, 'Swallow', ''],
            ['Kelewele', 15, 'Sides', 'Spicy fried plantain'],
            ['Sobolo (500ml)', 10, 'Drinks', 'Chilled hibiscus drink'],
            ['Coca-Cola (350ml)', 10, 'Drinks', ''],
        ],
        faqs: [
            ['Is the food very spicy?', 'Our shito and pepper come on the side, so you choose how hot it is.'],
            ['How long does delivery take?', 'Usually 30 to 45 minutes within Adum, Asafo, Bantama, Kejetia and Ahodwo.'],
        ],
    },
    {
        key: 'pharmacy',
        business: {
            id: 'demo-pharmacy', name: 'GoodHealth Pharmacy', status: 'active',
            industry: 'pharmacy', ai_engine: 'agent', owner_phone: OWNERS.pharmacy, plan: 'business', transaction_fee_pct: 2,
            bot_name: 'GoodHealth assistant', bot_location: 'East Legon, opposite the A&C Mall, Accra', delivery_zones: 'East Legon, Airport Residential, Madina and Adenta',
            description: 'Licensed community pharmacy with a pharmacist on duty during opening hours.',
        },
        settings: { is_open: true, open_time: '07:00', close_time: '23:00', delivery_fee: 15, auto_accept: false, delivery_enabled: true, pickup_enabled: true, pay_online_enabled: true, pay_directly_enabled: true },
        catalogue: [
            ['Paracetamol 500mg (24 tablets)', 12, 'Pain relief', '', { stock: 40 }],
            ['Ibuprofen 400mg (24 tablets)', 18, 'Pain relief', '', { stock: 25 }],
            ['ORS sachets (pack of 10)', 20, 'Rehydration', 'Oral rehydration salts', { stock: 30 }],
            ['Vitamin C 1000mg (20 effervescent)', 35, 'Vitamins', '', { stock: 3 }],
            ['Artemether-Lumefantrine 80/480 (malaria)', 55, 'Malaria', 'Antimalarial', { requires_prescription: true, stock: 20 }],
            ['Amoxicillin 500mg (21 capsules)', 45, 'Antibiotics', '', { requires_prescription: true, stock: 15 }],
            ['Malaria rapid test at the pharmacy', 30, 'Services', 'Finger-prick test, result in 20 minutes', { item_type: 'service', duration_minutes: 30 }],
            ['Blood pressure and sugar check', 25, 'Services', '', { item_type: 'service', duration_minutes: 30 }],
        ],
        faqs: [
            ['Do you accept NHIS?', 'Not at the moment. We accept MoMo and cash.'],
            ['Is a pharmacist available?', 'Yes, a licensed pharmacist is on duty from 7am to 11pm every day.'],
        ],
    },
    {
        key: 'boutique',
        business: {
            id: 'demo-boutique', name: 'Kente & Co', status: 'active',
            industry: 'boutique', ai_engine: 'agent', owner_phone: OWNERS.boutique, plan: 'growth', transaction_fee_pct: 2,
            bot_name: 'Esi', bot_location: 'Oxford Street, Osu, Accra', delivery_zones: 'anywhere in Accra and Tema; other regions by courier',
            description: 'Modern African fashion: kente and Ankara pieces, smocks, sandals and beads. Made in Ghana.',
        },
        settings: { is_open: true, open_time: '09:00', close_time: '19:00', delivery_fee: 25, auto_accept: false, delivery_enabled: true, pickup_enabled: true, pay_online_enabled: true, pay_directly_enabled: true },
        catalogue: [
            ['Kente wrap dress', 350, 'Women', 'Hand-woven kente panels, fully lined. Colours: gold/green, blue/gold', { sizes: 'S, M, L, XL', stock: 6 }],
            ['Ankara shirt (men)', 180, 'Men', 'Slim fit, short sleeve. Prints vary weekly', { sizes: 'M, L, XL, XXL', stock: 12 }],
            ['Northern smock (fugu)', 420, 'Men', 'Hand-woven in Bolgatanga', { sizes: 'M, L, XL', stock: 4 }],
            ['Leather sandals', 150, 'Shoes', 'Handmade in Kumasi', { sizes: '38 to 45', stock: 10 }],
            ['Krobo bead bracelet set', 60, 'Accessories', 'Set of 3 recycled-glass bead bracelets', { stock: 20 }],
            ['Tailoring fitting appointment', 50, 'Services', 'Measurements and alterations with our tailor; fee is deducted from any purchase', { item_type: 'service', duration_minutes: 45 }],
        ],
        faqs: [
            ['Can I return an item?', 'Unworn items with tags can be exchanged within 7 days. We do not give cash refunds on sale items.'],
            ['Do you ship outside Accra?', 'Yes, by courier to all regions in 1 to 3 days. The courier fee depends on the region.'],
        ],
        availability: [1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, opens: '10:00', closes: '18:00' })),
    },
];

function buildRows() {
    const rows = { businesses: [], registered_businesses: [], business_settings: [], menus: [], faqs: [], availability: [] };
    for (const shop of SHOPS) {
        const name = shop.business.name;
        rows.businesses.push({ ...shop.business, phone: '0' + shop.business.owner_phone.slice(3), contact_number: '0' + shop.business.owner_phone.slice(3) });
        rows.registered_businesses.push({ business_name: name, description: shop.business.description, owner_phone: shop.business.owner_phone });
        rows.business_settings.push({ business_name: name, ...shop.settings });
        shop.catalogue.forEach(([item_name, item_price, category, item_description, extra = {}], i) => rows.menus.push({
            id: `${shop.key}-${i + 1}`, business_name: name, item_name, item_price, category, item_description, available: true, item_type: 'product', ...extra,
        }));
        shop.faqs.forEach(([question, answer], i) => rows.faqs.push({ id: `${shop.key}-faq-${i + 1}`, business_name: name, question, answer }));
        for (const a of shop.availability || []) rows.availability.push({ business_name: name, ...a });
    }
    return rows;
}

module.exports = { SHOPS, OWNERS, buildRows };
