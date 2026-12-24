// How much of its plan each shop has used this plan month, and the warnings to its owner
// at 80% and 100%. Two counts: orders, and replies written by the smart assistant.
// Reaching a limit stops nothing: customers are still served.
// A plan month starts on the day of the month the shop was first approved. The database
// adds the registered_businesses row at that moment and never moves its created_at.
const supabase = require('./supabase');
const { alertOwner } = require('./ownerAlerts');

const LEVELS = [100, 80]; // highest first: a shop that jumps past both gets one message
const KINDS = [
    { kind: 'orders', limit: 'order_limit', label: 'orders' },
    { kind: 'replies', limit: 'reply_limit', label: 'assistant replies' },
];
const CHECK_EVERY_MIN = 10;
const HELP_NUMBER = '059 370 9856';

/** `day` (YYYY-MM-DD) plus n months. The 31st becomes the last day of a shorter month. */
function addMonths(day, n) {
    const [y, m, d] = day.split('-').map(Number);
    const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * The plan month that `now` falls in, in Ghana time (UTC). Always counted from the first
 * day, so a shop that joined on 31 January goes 28 February, 31 March and does not drift.
 */
function planMonth(startedAt, now = Date.now()) {
    const today = new Date(now).toISOString().slice(0, 10);
    const first = String(startedAt || today).slice(0, 10);
    const [y, m] = first.split('-').map(Number), [ty, tm] = today.split('-').map(Number);
    let n = (ty - y) * 12 + tm - m;
    if (addMonths(first, n) > today) n--;
    return { starts_on: addMonths(first, n), resets_on: addMonths(first, n + 1) };
}

/** { shop name: { orders, replies, starts_on, resets_on } } for each shop's current plan month. `names` limits it to those shops. */
async function usageByShop(now = Date.now(), names = null) {
    let q = supabase.from('businesses').select('name, created_at');
    if (names) q = q.in('name', names);
    const [shops, approved] = await Promise.all([q, supabase.from('registered_businesses').select('business_name, created_at')]);
    const failed = shops.error || approved.error;
    if (failed) throw new Error(failed.message);
    const approvedAt = Object.fromEntries((approved.data || []).map(r => [r.business_name, r.created_at]));
    const groups = {}; // shops with the same month are counted in one call
    for (const s of shops.data || []) {
        const month = planMonth(approvedAt[s.name] || s.created_at, now);
        (groups[month.starts_on + month.resets_on] ||= { month, names: new Set() }).names.add(s.name);
    }
    const usage = {};
    await Promise.all(Object.values(groups).map(async g => {
        const { data, error } = await supabase.rpc('plan_usage', { p_from: g.month.starts_on + 'T00:00:00Z', p_to: g.month.resets_on + 'T00:00:00Z' });
        if (error) throw new Error(error.message);
        for (const r of data || []) {
            if (g.names.has(r.business_name)) usage[r.business_name] = { orders: Number(r.orders), replies: Number(r.replies), ...g.month };
        }
    }));
    return usage;
}

const dayText = date => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

function levelReached(used, limit) {
    if (!(limit > 0)) return null;
    return LEVELS.find(l => used * 100 >= limit * l) || null;
}

function warning(business, plan, { label }, level, used, limit, resetsOn) {
    const again = `The count starts again on ${dayText(resetsOn)}.`;
    const params = [business.name, `${used} of ${limit}`, label, plan.name];
    return level === 100
        ? {
            text: `📊 *${business.name}* has used all ${limit} ${label} in the ${plan.name} plan this month (${used} so far). ${again}\n\nYour assistant is still working and no customer is cut off. To move to a bigger plan, message Delivagh on ${HELP_NUMBER}.`,
            template: { name: 'owner_plan_limit_reached', params },
        }
        : {
            text: `📊 *${business.name}* has used ${used} of the ${limit} ${label} in the ${plan.name} plan this month. ${again}\n\nYour assistant is working as normal. To move to a bigger plan, message Delivagh on ${HELP_NUMBER}.`,
            template: { name: 'owner_plan_limit_close', params },
        };
}

/** Claims the warning before sending, so it goes out once even with two servers. */
async function claim(row) {
    const { data, error } = await supabase.from('plan_limit_alerts')
        .upsert(row, { onConflict: 'business_name,month,kind,level,limit_value', ignoreDuplicates: true }).select();
    if (error) throw new Error(error.message);
    return data.length > 0;
}

async function runLimitWarnings(now = Date.now()) {
    const [usage, shops, plans] = await Promise.all([
        usageByShop(now),
        supabase.from('businesses').select('name, plan, status, owner_phone, owner_last_seen_at').eq('status', 'active'),
        supabase.from('plans').select('*'),
    ]);
    const failed = shops.error || plans.error;
    if (failed) throw new Error(failed.message);
    let sent = 0;
    for (const business of shops.data || []) {
        const plan = (plans.data || []).find(p => p.id === business.plan);
        const shopUsage = usage[business.name];
        if (!plan || !business.owner_phone || !shopUsage) continue;
        for (const k of KINDS) {
            const used = shopUsage[k.kind];
            const limit = plan[k.limit];
            const level = levelReached(used, limit);
            if (!level) continue;
            const row = { business_name: business.name, month: shopUsage.starts_on, kind: k.kind, level, limit_value: limit };
            if (!await claim(row)) continue;
            const w = warning(business, plan, k, level, used, limit, shopUsage.resets_on);
            if (await alertOwner(business, w.text, w.template)) sent++;
            else await supabase.from('plan_limit_alerts').delete().match(row); // tried again at the next check
        }
    }
    return sent;
}

/** Called by the two-minute timer; counting a whole month that often would be waste. */
async function runLimitWarningsTick(now = Date.now()) {
    if (new Date(now).getUTCMinutes() % CHECK_EVERY_MIN >= 2) return 0;
    return runLimitWarnings(now);
}

module.exports = { usageByShop, runLimitWarnings, runLimitWarningsTick, planMonth, levelReached };
