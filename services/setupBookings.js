// Set-up bookings: while sign-ups are closed, the website takes a name, a business
// and a WhatsApp number, and Delivagh contacts the owner to set the shop up.
const supabase = require('./supabase');
const runtime = require('./runtime');
const { alertAdmin } = require('./signups');

const PLANS = ['starter', 'business', 'growth'];
const TIMES = ['morning', 'afternoon', 'evening'];
const MAX_DAYS_AHEAD = 31;
const COLUMNS = 'id, created_at, updated_at, name, business_name, phone, preferred_day, preferred_time, plan, status';

function fail(message, status = 400) {
    const e = new Error(message);
    e.status = status;
    return e;
}

const line = (v, max) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, max);

/** 0XXXXXXXXX, or null when it is not a Ghana mobile number. */
function ghanaPhone(v) {
    const d = (typeof v === 'string' ? v : '').replace(/\D/g, '');
    const rest = d.length === 12 && d.startsWith('233') ? d.slice(3) : d.length === 10 && d.startsWith('0') ? d.slice(1) : d.length === 9 ? d : '';
    return /^[235]\d{8}$/.test(rest) ? '0' + rest : null;
}

/** A real date from today (Ghana is on UTC) to a month ahead, or null. */
function bookingDay(v, now) {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const t = Date.parse(v + 'T00:00:00Z');
    if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== v) return null;
    const today = Date.parse(new Date(now).toISOString().slice(0, 10) + 'T00:00:00Z');
    return t >= today && t <= today + MAX_DAYS_AHEAD * 86400000 ? v : null;
}

function alertText(b, changed) {
    const when = [b.preferred_day, b.preferred_time].filter(Boolean).join(', ') || 'any time';
    return `${changed ? '🔁 Set-up booking changed' : '📅 New set-up booking'}: ${b.business_name}\n${b.name} · ${b.phone}\nBest time: ${when}` +
        (b.plan ? `\nPlan: ${b.plan}` : '') + '\nhttps://www.delivagh.app/admin';
}

async function createBooking(body, now = Date.now()) {
    const b = body && typeof body === 'object' ? body : {};
    // Hidden field that people never see: only bots fill it in.
    if (line(b.website, 10)) return { ok: true };

    const name = line(b.name, 80);
    const business_name = line(b.business_name, 80);
    const phone = ghanaPhone(b.phone);
    if (name.length < 2) throw fail('Enter your name');
    if (business_name.length < 2) throw fail('Enter your business name');
    if (!phone) throw fail('Enter a Ghana WhatsApp number');

    const fields = {
        name, business_name,
        preferred_day: bookingDay(b.preferred_day, now),
        preferred_time: TIMES.includes(b.preferred_time) ? b.preferred_time : null,
        plan: PLANS.includes(b.plan) ? b.plan : null,
        updated_at: new Date(now).toISOString(),
    };
    const updateOpen = () => supabase.from('setup_bookings').update(fields).eq('phone', phone).eq('status', 'new').select('id');

    let { data: open, error } = await updateOpen();
    if (error) throw new Error(error.message);
    let changed = !!open?.length;
    if (!changed) {
        ({ error } = await supabase.from('setup_bookings').insert({ ...fields, phone, status: 'new' }));
        if (error?.code === '23505') { // sent twice at the same moment
            ({ data: open, error } = await updateOpen());
            changed = true;
        }
        if (error) throw new Error(error.message);
    }
    runtime.background(alertAdmin(alertText({ ...fields, phone }, changed)));
    return { ok: true };
}

/** Open bookings, newest first. */
async function listBookings() {
    const { data, error } = await supabase.from('setup_bookings').select(COLUMNS)
        .eq('status', 'new').order('created_at', { ascending: false }).limit(500);
    if (error) throw new Error(error.message);
    return data || [];
}

async function finishBooking(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail('Booking not found', 404);
    const { data, error } = await supabase.from('setup_bookings')
        .update({ status: 'done', updated_at: new Date().toISOString() }).eq('id', id).select('id');
    if (error) throw new Error(error.message);
    if (!data?.length) throw fail('Booking not found', 404);
    return { ok: true };
}

module.exports = { createBooking, listBookings, finishBooking, ghanaPhone, bookingDay };
