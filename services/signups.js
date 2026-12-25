// Sign-ups the admin page could not see, and alerts to Delivagh about new ones.
//
// A shop's row in `businesses` is only written once the owner has confirmed
// their email AND signed in again (email sign-up), or filled in "Add your shop"
// (Google sign-up). Until then the sign-up exists only as a Supabase login,
// with the shop details kept in its user_metadata (pending_business_name, ...).
// These helpers list those logins for the admin page, let the admin approve one
// straight away (confirm the email and create the shop), and tell Delivagh on
// WhatsApp about every new sign-up and every shop waiting for approval.
const supabase = require('./supabase');
const { newShopFields, ensureSettings } = require('./shopSetup');
const { sendWhatsApp, sendTemplate } = require('./whatsappSend');

const PAGE = 1000;

async function allUsers() {
    const users = [];
    for (let page = 1; page <= 20; page++) {
        const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: PAGE });
        if (error) throw new Error(error.message);
        const batch = data?.users || [];
        users.push(...batch);
        if (batch.length < PAGE) break;
    }
    return users;
}

function details(u) {
    const m = u.user_metadata || {};
    return {
        business_name: m.pending_business_name || null,
        phone: m.pending_business_phone || null,
        plan: m.pending_plan || null,
        industry: m.pending_industry || null,
    };
}

function publicSignup(u) {
    return {
        id: u.id,
        email: u.email || null,
        created_at: u.created_at,
        email_confirmed: !!u.email_confirmed_at,
        last_sign_in_at: u.last_sign_in_at || null,
        provider: u.app_metadata?.provider || 'email',
        ...details(u),
    };
}

/** Logins with no shop yet (newest first). */
async function listUnfinishedSignups() {
    const [users, { data: shops, error }] = await Promise.all([
        allUsers(),
        supabase.from('businesses').select('user_id'),
    ]);
    if (error) throw new Error(error.message);
    const withShop = new Set((shops || []).map(s => s.user_id).filter(Boolean));
    return users
        .filter(u => !withShop.has(u.id) && !u.app_metadata?.is_admin)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .map(publicSignup);
}

function fail(message, status = 400) {
    const e = new Error(message);
    e.status = status;
    return e;
}

/**
 * Confirm the email and create the shop from what the owner typed at sign-up,
 * already approved (with its plan's modules). If the owner never gave shop
 * details (a Google sign-up that stopped early), only the email is confirmed:
 * they are asked for the details at their next sign-in.
 */
async function approveSignup(userId) {
    const { data, error } = await supabase.auth.admin.getUserById(userId);
    if (error || !data?.user) throw fail('Sign-up not found', 404);
    const u = data.user;
    const d = details(u);

    const { data: existing } = await supabase.from('businesses').select('id, name, status').eq('user_id', u.id).maybeSingle();
    if (existing) throw fail(`This login already has a shop (${existing.name}). Approve it under Waiting for approval.`, 409);

    if (d.business_name) {
        const { data: sameName } = await supabase.from('businesses').select('id').eq('name', d.business_name).limit(1);
        if (sameName?.length) throw fail('Another shop already uses this name.', 409);
        if (d.phone) {
            const { data: samePhone } = await supabase.from('businesses').select('id').eq('phone', d.phone).limit(1);
            if (samePhone?.length) throw fail('Another shop already uses this phone number.', 409);
        }
    }

    const meta = { ...(u.user_metadata || {}) };
    delete meta.pending_business_name; delete meta.pending_business_phone; delete meta.pending_plan; delete meta.pending_industry;
    const { error: upErr } = await supabase.auth.admin.updateUserById(u.id, {
        email_confirm: true,
        ...(d.business_name ? { user_metadata: meta } : {}),
    });
    if (upErr) throw fail('Could not confirm the email: ' + upErr.message, 500);

    if (!d.business_name) return { confirmed: true, shop: null };

    const plan = d.plan || 'starter';
    const { data: planRow } = await supabase.from('plans').select('modules').eq('id', plan).maybeSingle();
    const row = {
        name: d.business_name, phone: d.phone, user_id: u.id, status: 'active', plan,
        industry: d.industry || 'restaurant', ...newShopFields({ phone: d.phone }),
        ...(planRow?.modules ? { modules: planRow.modules } : {}),
    };
    await ensureSettings(d.business_name);
    const { data: shop, error: insErr } = await supabase.from('businesses').insert(row).select('id, name, status').single();
    if (insErr) throw fail('Could not create the shop: ' + insErr.message, 500);
    await supabase.from('registered_businesses')
        .upsert([{ business_name: d.business_name, description: '', owner_phone: d.phone || '' }], { onConflict: 'business_name' });
    return { confirmed: true, shop };
}

async function deleteSignup(userId) {
    const { data: shop } = await supabase.from('businesses').select('id').eq('user_id', userId).maybeSingle();
    if (shop) throw fail('This login has a shop. Reject or suspend the shop instead.', 409);
    const { error } = await supabase.auth.admin.deleteUser(userId);
    if (error) throw fail(error.message, 500);
    return { deleted: true };
}

// ── Alerts to Delivagh ──────────────────────────────────

const MAX_ALERTS_PER_TICK = 10;

async function alertAdmin(text) {
    const to = process.env.ADMIN_ALERT_PHONE;
    if (!to) return false;
    try {
        await sendWhatsApp(to, text, { shared: true });
        return true;
    } catch (e) {
        // Outside WhatsApp's 24-hour window a plain message is refused; an
        // approved template still gets through.
        const tpl = process.env.SIGNUP_ALERT_TEMPLATE;
        if (!tpl) { console.log('[signups] alert failed:', e.message); return false; }
        try {
            await sendTemplate(to, tpl, [text.replace(/\s*\n+\s*/g, ' · ').slice(0, 900)], { shared: true });
            return true;
        } catch (e2) {
            console.log('[signups] alert template failed:', e2.message);
            return false;
        }
    }
}

const ADMIN_URL = 'https://www.delivagh.app/admin';

/**
 * Called every couple of minutes. Each login is announced once (flag in its
 * app_metadata), and each shop once more when it starts waiting for approval.
 * Logins older than ALERT_SINCE are marked without a message, so switching
 * this on does not replay old sign-ups.
 */
async function runSignupAlerts(now = Date.now()) {
    if (!process.env.ADMIN_ALERT_PHONE) return 0;
    const since = Date.parse(process.env.SIGNUP_ALERTS_SINCE || '') || now - 24 * 3600 * 1000;
    const users = await allUsers();
    const { data: shops } = await supabase.from('businesses').select('id, name, phone, plan, status, user_id');
    const shopOf = new Map((shops || []).filter(s => s.user_id).map(s => [s.user_id, s]));
    let sent = 0;
    for (const u of users) {
        if (sent >= MAX_ALERTS_PER_TICK) break;
        if (u.app_metadata?.is_admin) continue;
        const flags = u.app_metadata || {};
        const shop = shopOf.get(u.id);
        const old = Date.parse(u.created_at) < since;
        const update = {};
        let text = null;

        if (!flags.signup_alerted_at) {
            update.signup_alerted_at = new Date(now).toISOString();
            if (!old) {
                const d = details(u);
                const name = shop?.name || d.business_name;
                text = `🆕 New Delivagh sign-up: ${u.email || 'no email'}` +
                    (name ? `\nShop: ${name}` : '') + ((shop?.phone || d.phone) ? ` · ${shop?.phone || d.phone}` : '') +
                    ((shop?.plan || d.plan) ? `\nPlan: ${shop?.plan || d.plan}` : '') +
                    (shop?.status === 'pending' ? '\nWaiting for your approval.'
                        : u.email_confirmed_at ? '' : '\nEmail not confirmed yet.') +
                    `\n${ADMIN_URL}`;
            }
            if (shop?.status === 'pending') update.pending_alerted_shop = String(shop.id);
        } else if (shop?.status === 'pending' && flags.pending_alerted_shop !== String(shop.id)) {
            update.pending_alerted_shop = String(shop.id);
            if (!old || Date.parse(flags.signup_alerted_at) >= since) {
                text = `⏳ ${shop.name} is waiting for your approval (${u.email || 'no email'}).\n${ADMIN_URL}`;
            }
        }
        if (!Object.keys(update).length) continue;
        // Mark first, so a failed send is not retried every two minutes.
        const { error } = await supabase.auth.admin.updateUserById(u.id, { app_metadata: { ...flags, ...update } });
        if (error) { console.log('[signups] could not mark', u.id, error.message); continue; }
        if (text && await alertAdmin(text)) sent++;
    }
    return sent;
}

module.exports = { allUsers, listUnfinishedSignups, approveSignup, deleteSignup, runSignupAlerts, alertAdmin };
