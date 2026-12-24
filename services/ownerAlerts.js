// WhatsApp alerts to a shop's owner, always sent from the Delivagh number.
//
// WhatsApp delivers an ordinary message only within 24 hours of the owner's last
// message to the Delivagh number. Outside that window Meta usually accepts the
// message and drops it later, so the window is checked here first and an
// approved template is sent instead. Until Meta has approved the templates the
// ordinary message is still tried.
const supabase = require('./supabase');
const { sendWhatsApp, sendTemplate } = require('./whatsappSend');
const { alertPhone } = require('./shopSetup');

const WINDOW_MS = (24 * 60 - 10) * 60 * 1000; // ten minutes short of 24 hours, to be safe

// The wording Meta approves (category: utility, language: en). {{n}} is filled in
// from `params`, in order. `example` is what Meta's reviewers see.
const TEMPLATES = {
    owner_customer_waiting: {
        body: 'A customer needs you at {{1}}.\n\nCustomer: {{2}}\nWhat they need: {{3}}\n\nYour assistant has paused this chat. Swipe on this message to reply, and your answer goes to this customer.',
        example: ['Glow Beauty Salon', '0241234567', 'Refund for a damaged item'],
    },
    owner_customer_still_waiting: {
        body: 'A customer has been waiting 30 minutes for you at {{1}}.\n\nCustomer: {{2}}\nWhat they need: {{3}}\n\nSwipe on this message to reply, and your answer goes to this customer. If you have not replied 1 hour after they asked, your assistant will help them again with normal orders and bookings.',
        example: ['Glow Beauty Salon', '0241234567', 'Refund for a damaged item'],
    },
    owner_new_order: {
        body: 'You have a new order at {{1}}.\n\nOrder: {{2}}\nCustomer: {{3}}\nItems: {{4}}\nTotal: GHS {{5}}\n\nOpen your Delivagh dashboard to see it. To write to this customer, swipe on this message and reply.',
        example: ['Auntie Ama\'s Kitchen', '8389C52E', 'Kofi', '2x Jollof rice with chicken', '100.00'],
    },
    owner_new_booking: {
        body: 'You have a new booking at {{1}}.\n\nService: {{2}}\nCustomer: {{3}}\nTime: {{4}}\n\nOpen Bookings on your Delivagh dashboard to see it. To write to this customer, swipe on this message and reply.',
        example: ['Glow Beauty Salon', 'Wash and set', 'Esi', '26 December 2026 at 17:00'],
    },
    owner_plan_limit_close: {
        body: 'Your shop {{1}} is close to its monthly plan limit.\n\nUsed this plan month: {{2}} {{3}}\nYour plan: {{4}}\n\nYour assistant is working as normal. You can see the count, and the day it starts again, on your Delivagh dashboard, on the AI assistant page.\n\nTo move to a bigger plan, message Delivagh on 059 370 9856.',
        example: ['Glow Beauty Salon', '40 of 50', 'orders', 'Starter'],
    },
    owner_plan_limit_reached: {
        body: 'Your shop {{1}} has reached its monthly plan limit.\n\nUsed this plan month: {{2}} {{3}}\nYour plan: {{4}}\n\nYour assistant is still working and no customer is cut off. You can see the count, and the day it starts again, on your Delivagh dashboard, on the AI assistant page.\n\nTo move to a bigger plan, message Delivagh on 059 370 9856.',
        example: ['Glow Beauty Salon', '50 of 50', 'orders', 'Starter'],
    },
};

/** Meta refuses line breaks, tabs, long runs of spaces and empty values inside {{n}}. */
function cleanParam(p) {
    return String(p ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || '-';
}

function windowOpen(business, now = Date.now()) {
    const seen = Date.parse(business?.owner_last_seen_at || '');
    return Number.isFinite(seen) && now - seen < WINDOW_MS;
}

/**
 * Alert the owner. `template` is { name, params }; leave it out for messages that
 * are not worth a paid template (each line a waiting customer writes).
 * `about` is { customer_phone, kind }: swiping on the alert and replying writes to that customer.
 * Never throws: a failed alert must not break the customer's chat.
 */
async function alertOwner(business, text, template = null, about = null) {
    const to = alertPhone(business?.owner_phone);
    if (!to) return false;
    const plain = () => sendWhatsApp(to, text, { shared: true });
    const tpl = template && (() => sendTemplate(to, template.name, template.params.map(cleanParam), { shared: true, language: 'en' }));
    const tries = !tpl ? [plain] : windowOpen(business) ? [plain, tpl] : [tpl, plain];
    for (const send of tries) {
        let result;
        try { result = await send(); }
        catch (e) { console.error('[owner-alert]', template?.name || 'message', 'failed:', e.message); continue; }
        if (about) await rememberAlert(result, { business_name: business.name, ...about });
        return true;
    }
    return false;
}

/** Remember which customer a message to the owner was about. `result` is WhatsApp's answer to the send. */
async function rememberAlert(result, { business_name, customer_phone, kind = 'customer' }) {
    const message_id = result?.messages?.[0]?.id;
    if (!message_id || !customer_phone) return;
    try {
        const { error } = await supabase.from('owner_alerts').upsert({ message_id, business_name, customer_phone, kind }, { onConflict: 'message_id' });
        if (error) throw new Error(error.message);
    } catch (e) { console.error('[owner-alert] could not remember the customer:', e.message); }
}

/** The alert the owner swiped on, if it was about a customer of one of these shops. */
async function findAlert(messageId, shopNames) {
    if (!messageId) return null;
    const { data } = await supabase.from('owner_alerts').select('*').eq('message_id', String(messageId)).maybeSingle();
    return data && shopNames.includes(data.business_name) ? data : null;
}

module.exports = { alertOwner, rememberAlert, findAlert, windowOpen, cleanParam, TEMPLATES };
