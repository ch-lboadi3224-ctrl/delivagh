// Puts the three demo shops (demo/seed.js) into a real Supabase database, so the
// demo can run on the real WhatsApp number. Safe to run again: it replaces the
// demo shops' rows and touches nothing else.
//
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm run seed:demo
//
// Needs both migrations in migrations/ applied first. The owner phones in
// demo/seed.js are placeholders: set DEMO_OWNER_CHOPBAR, DEMO_OWNER_PHARMACY and
// DEMO_OWNER_BOUTIQUE (e.g. 233241234567) to real numbers to try owner mode.
require('dotenv').config({ quiet: true });
const { createClient } = require('@supabase/supabase-js');
const { SHOPS, buildRows } = require('./seed');

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
    console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY first.');
    process.exit(1);
}
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const ownerOverride = {
    chopbar: process.env.DEMO_OWNER_CHOPBAR,
    pharmacy: process.env.DEMO_OWNER_PHARMACY,
    boutique: process.env.DEMO_OWNER_BOUTIQUE,
};

async function must(label, promise) {
    const { error } = await promise;
    if (error) throw new Error(`${label}: ${error.message}`);
}

(async () => {
    const rows = buildRows();
    const names = SHOPS.map(s => s.business.name);

    // Clear the demo shops' own rows (never other businesses).
    for (const table of ['menus', 'faqs', 'availability', 'business_settings', 'registered_businesses']) {
        await must('clear ' + table, db.from(table).delete().in('business_name', names));
    }

    for (const shop of SHOPS) {
        const b = rows.businesses.find(r => r.name === shop.business.name);
        const owner = ownerOverride[shop.key] || b.owner_phone;
        const { id: _demoId, ...business } = b;
        Object.assign(business, { owner_phone: owner, phone: '0' + owner.slice(3), contact_number: '0' + owner.slice(3) });
        const { data: existing } = await db.from('businesses').select('id').eq('name', business.name).maybeSingle();
        if (existing) await must('update business', db.from('businesses').update(business).eq('id', existing.id));
        else await must('insert business', db.from('businesses').insert(business));
    }

    const strip = list => list.map(({ id: _id, ...r }) => r);
    await must('registered_businesses', db.from('registered_businesses').insert(rows.registered_businesses.map(r => ({ business_name: r.business_name }))));
    await must('business_settings', db.from('business_settings').insert(rows.business_settings));
    await must('menus', db.from('menus').insert(strip(rows.menus)));
    await must('faqs', db.from('faqs').insert(rows.faqs));
    await must('availability', db.from('availability').insert(rows.availability));

    console.log('Seeded: ' + names.join(', '));
})().catch(e => {
    console.error('Seeding failed:', e.message);
    process.exit(1);
});
