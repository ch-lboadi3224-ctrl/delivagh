// Timed jobs for the agent modules, run every couple of minutes (setInterval on
// Node, the cron trigger on Workers):
//   * booking reminders: the customer gets a reminder about 2 hours before
//   * support follow-up: if a chat handed to the owner has waited 30 minutes,
//     the owner is reminded once; after 1 hour the assistant helps again
// Each job claims its row before sending, so two servers never both send.
//
// WhatsApp only allows free-form messages within 24 hours of the customer's last
// message; outside that window a booking reminder fails and is not retried.
// Alerts to owners use approved templates then (services/ownerAlerts.js).
const supabase = require('../supabase');
const { sendWhatsApp } = require('../whatsappSend');
const { alertOwner } = require('../ownerAlerts');
const { localPhone } = require('./tools');

const BOOKING_REMIND_BEFORE_MS = 2 * 60 * 60 * 1000;
const HANDOFF_NUDGE_AFTER_MS = 30 * 60 * 1000;
const BOT_RETURNS_AFTER_MS = 60 * 60 * 1000;
const CUSTOMER_WINDOW_MS = 23 * 60 * 60 * 1000;
const OWNER_REMINDED = 'Owner reminded';
const OWNER_TOOK_OVER = 'Owner took over the chat'; // logged by the dashboard's Take over button

const fmtTime = iso => {
    const d = new Date(iso); // Ghana time = UTC
    return d.toISOString().slice(11, 16);
};

async function runBookingReminders(now = Date.now()) {
    const { data: due, error } = await supabase.from('bookings')
        .select('id, business_name, customer_phone, customer_name, service_name, starts_at')
        .eq('status', 'booked').is('reminder_sent_at', null)
        .gt('starts_at', new Date(now).toISOString())
        .lte('starts_at', new Date(now + BOOKING_REMIND_BEFORE_MS).toISOString())
        .limit(25);
    if (error || !due?.length) return 0;
    let sent = 0;
    for (const b of due) {
        const { data: claimed } = await supabase.from('bookings')
            .update({ reminder_sent_at: new Date(now).toISOString() })
            .eq('id', b.id).is('reminder_sent_at', null).select('id');
        if (!claimed?.length) continue;
        const { data: biz } = await supabase.from('businesses').select('bot_location').eq('name', b.business_name).maybeSingle();
        const where = biz?.bot_location ? ` at ${biz.bot_location}` : '';
        try {
            await sendWhatsApp(b.customer_phone,
                `⏰ Reminder: your *${b.service_name}* at *${b.business_name}* is today at *${fmtTime(b.starts_at)}*${where}.\n\nNeed to change it? Just reply here.`, { business: b.business_name });
            sent++;
        } catch (e) {
            console.log('[reminders] booking reminder failed', b.id, e.message);
        }
    }
    return sent;
}

/**
 * Since when a chat handed to the owner has gone unanswered (ms), or null when the
 * owner spoke last. Also whether the owner was already reminded about this wait.
 */
async function ownerWait(c) {
    const start = c.human_since || c.last_message_at;
    const { data: rows } = await supabase.from('messages').select('sender, body, created_at')
        .eq('conversation_id', c.id).gte('created_at', start).order('created_at', { ascending: true }).limit(500);
    let since = start, reminded = false, lastCustomer = null;
    for (const m of rows || []) {
        if (m.sender === 'owner' || (m.sender === 'system' && m.body === OWNER_TOOK_OVER)) { since = null; reminded = false; }
        else if (m.sender === 'system' && m.body === OWNER_REMINDED) reminded = true;
        else if (m.sender === 'customer') { since = since || m.created_at; lastCustomer = m.created_at; }
    }
    return { since: since ? Date.parse(since) : null, reminded, lastCustomer: Date.parse(lastCustomer || start) };
}

const logSystem = (c, body) => supabase.from('messages').insert({ conversation_id: c.id, business_name: c.business_name, customer_phone: c.customer_phone, direction: 'out', sender: 'system', body });

/** Chats waiting for the owner: remind the owner after 30 minutes, let the assistant help again after 1 hour. */
async function runHandoffNudges(now = Date.now()) {
    const { data: waiting, error } = await supabase.from('conversations')
        .select('id, business_name, customer_phone, customer_name, handoff_reason, last_message_at, human_since')
        .eq('status', 'human').is('bot_resumed_at', null).order('last_message_at', { ascending: false }).limit(200);
    if (error || !waiting?.length) return 0;
    let done = 0;
    for (const c of waiting) {
        const wait = await ownerWait(c);
        if (wait.since == null || now - wait.since < HANDOFF_NUDGE_AFTER_MS) continue;
        const { data: biz } = await supabase.from('businesses').select('name, owner_phone, owner_last_seen_at, ai_engine').eq('name', c.business_name).maybeSingle();
        if (now - wait.since >= BOT_RETURNS_AFTER_MS) {
            if (biz?.ai_engine === 'agent' && await letBotReturn(c, wait, now)) done++;
        } else if (biz?.owner_phone && !wait.reminded) {
            await logSystem(c, OWNER_REMINDED);
            const phone = localPhone(c.customer_phone);
            const sent = await alertOwner(biz,
                `⏳ ${c.customer_name ? `${c.customer_name} (${phone})` : phone} has been waiting 30 minutes for you${c.handoff_reason ? `: ${c.handoff_reason}` : ''}.\n\n*Swipe on this message to reply* to them. If you haven't replied after 1 hour, the bot will help them again with normal orders and bookings.`,
                { name: 'owner_customer_still_waiting', params: [c.business_name, phone, c.handoff_reason || 'To talk to you'] },
                { customer_phone: c.customer_phone });
            if (sent) done++;
        }
    }
    return done;
}

/** The chat still counts as waiting for the owner; any reply from the owner makes the bot quiet again. */
async function letBotReturn(c, wait, now) {
    const { data: claimed } = await supabase.from('conversations')
        .update({ bot_resumed_at: new Date(now).toISOString() })
        .eq('id', c.id).eq('status', 'human').is('bot_resumed_at', null).select('id');
    if (!claimed?.length) return false;
    await logSystem(c, 'No reply from the owner for 1 hour, so the assistant is helping again');
    if (now - wait.lastCustomer > CUSTOMER_WINDOW_MS) return true; // WhatsApp would refuse the message
    const text = `Sorry for the wait 🙏 The owner hasn't been able to reply yet, but your message is still with them. Meanwhile I can help you with orders, bookings or questions about the shop.`;
    try {
        await sendWhatsApp(c.customer_phone, text, { business: c.business_name });
        await supabase.from('messages').insert({ conversation_id: c.id, business_name: c.business_name, customer_phone: c.customer_phone, direction: 'out', sender: 'bot', body: text });
    } catch (e) {
        console.log('[reminders] could not tell the customer the bot is back', c.id, e.message);
    }
    return true;
}

async function runAgentReminders(now = Date.now()) {
    const bookings = await runBookingReminders(now).catch(e => { console.log('[reminders] bookings:', e.message); return 0; });
    const handoffs = await runHandoffNudges(now).catch(e => { console.log('[reminders] handoffs:', e.message); return 0; });
    const signups = await require('../signups').runSignupAlerts(now).catch(e => { console.log('[reminders] signups:', e.message); return 0; });
    const limits = await require('../planLimits').runLimitWarningsTick(now).catch(e => { console.log('[reminders] plan limits:', e.message); return 0; });
    return { bookings, handoffs, signups, limits };
}

module.exports = { runAgentReminders, runBookingReminders, runHandoffNudges };
