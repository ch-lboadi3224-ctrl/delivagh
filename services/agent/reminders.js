// Timed jobs for the agent modules, run every couple of minutes (setInterval on
// Node, the cron trigger on Workers):
//   * booking reminders: the customer gets a reminder about 2 hours before
//   * support follow-up: if a chat handed to the owner has waited 30 minutes,
//     the owner is reminded once
// Each job claims its row before sending, so two servers never both send.
//
// WhatsApp only allows free-form messages within 24 hours of the customer's last
// message; outside that window a reminder fails and is not retried. Approved
// message templates (message_templates table) will cover that case later.
const supabase = require('../supabase');
const { sendWhatsApp } = require('../whatsappSend');
const { localPhone } = require('./tools');

const BOOKING_REMIND_BEFORE_MS = 2 * 60 * 60 * 1000;
const HANDOFF_NUDGE_AFTER_MS = 30 * 60 * 1000;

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

async function runHandoffNudges(now = Date.now()) {
    const cutoff = new Date(now - HANDOFF_NUDGE_AFTER_MS).toISOString();
    const { data: waiting, error } = await supabase.from('conversations')
        .select('id, business_name, customer_phone, customer_name, handoff_reason, last_message_at')
        .eq('status', 'human').lte('last_message_at', cutoff).limit(25);
    if (error || !waiting?.length) return 0;
    let sent = 0;
    for (const c of waiting) {
        // Only when the customer spoke last (not after the owner's reply), and once:
        // the reminder itself is logged in the chat, so it becomes the last message.
        const { data: last } = await supabase.from('messages').select('sender')
            .eq('conversation_id', c.id).order('created_at', { ascending: false }).limit(1);
        if (!last?.length || last[0].sender !== 'customer') continue;
        const { data: biz } = await supabase.from('businesses').select('owner_phone').eq('name', c.business_name).maybeSingle();
        if (!biz?.owner_phone) continue;
        await supabase.from('messages').insert({ conversation_id: c.id, business_name: c.business_name, customer_phone: c.customer_phone, direction: 'out', sender: 'system', body: 'Owner reminded' });
        const who = c.customer_name ? `${c.customer_name} (${localPhone(c.customer_phone)})` : localPhone(c.customer_phone);
        try {
            await sendWhatsApp(biz.owner_phone,
                `⏳ ${who} has been waiting 30 minutes for you${c.handoff_reason ? `: ${c.handoff_reason}` : ''}.\n\nReply with "reply ${localPhone(c.customer_phone)} …", or "hand back ${localPhone(c.customer_phone)}" to let the bot answer.`, { shared: true });
            sent++;
        } catch (e) {
            console.log('[reminders] owner nudge failed', c.id, e.message);
        }
    }
    return sent;
}

async function runAgentReminders(now = Date.now()) {
    const bookings = await runBookingReminders(now).catch(e => { console.log('[reminders] bookings:', e.message); return 0; });
    const handoffs = await runHandoffNudges(now).catch(e => { console.log('[reminders] handoffs:', e.message); return 0; });
    const signups = await require('../signups').runSignupAlerts(now).catch(e => { console.log('[reminders] signups:', e.message); return 0; });
    return { bookings, handoffs, signups };
}

module.exports = { runAgentReminders, runBookingReminders, runHandoffNudges };
