// How much of its plan each shop has used this month, and the warnings to its owner
// at 80% and 100%. Two counts: orders, and replies written by the smart assistant.
// Reaching a limit stops nothing: customers are still served.
const supabase = require('./supabase');
const { alertOwner } = require('./ownerAlerts');

const LEVELS = [100, 80]; // highest first: a shop that jumps past both gets one message
const KINDS = [
    { kind: 'orders', limit: 'order_limit', label: 'orders' },
    { kind: 'replies', limit: 'reply_limit', label: 'assistant replies' },
];
const CHECK_EVERY_MIN = 10;
const HELP_NUMBER = '059 370 9856';

/** The calendar month in Ghana (UTC). */
function monthRange(now = Date.now()) {
    const d = new Date(now);
    const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    const to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
    return { from: from.toISOString(), to: to.toISOString(), month: from.toISOString().slice(0, 10) };
}

/** { shop name: { orders, replies } } for this month. */
async function usageByShop(now = Date.now()) {
    const { from, to } = monthRange(now);
    const { data, error } = await supabase.rpc('plan_usage', { p_from: from, p_to: to });
    if (error) throw new Error(error.message);
    return Object.fromEntries((data || []).map(r => [r.business_name, { orders: Number(r.orders), replies: Number(r.replies) }]));
}

function levelReached(used, limit) {
    if (!(limit > 0)) return null;
    return LEVELS.find(l => used * 100 >= limit * l) || null;
}

function warning(business, plan, { label }, level, used, limit) {
    const params = [business.name, `${used} of ${limit}`, label, plan.name];
    return level === 100
        ? {
            text: `📊 *${business.name}* has used all ${limit} ${label} in the ${plan.name} plan this month (${used} so far).\n\nYour assistant is still working and no customer is cut off. To move to a bigger plan, message Delivagh on ${HELP_NUMBER}.`,
            template: { name: 'owner_plan_limit_reached', params },
        }
        : {
            text: `📊 *${business.name}* has used ${used} of the ${limit} ${label} in the ${plan.name} plan this month.\n\nYour assistant is working as normal. To move to a bigger plan, message Delivagh on ${HELP_NUMBER}.`,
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
    const { month } = monthRange(now);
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
        if (!plan || !business.owner_phone) continue;
        for (const k of KINDS) {
            const used = usage[business.name]?.[k.kind] || 0;
            const limit = plan[k.limit];
            const level = levelReached(used, limit);
            if (!level) continue;
            const row = { business_name: business.name, month, kind: k.kind, level, limit_value: limit };
            if (!await claim(row)) continue;
            const w = warning(business, plan, k, level, used, limit);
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

module.exports = { usageByShop, runLimitWarnings, runLimitWarningsTick, monthRange, levelReached };
