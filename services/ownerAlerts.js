// WhatsApp alerts to a shop's owner, always sent from the Delivagh number.
//
// WhatsApp delivers an ordinary message only within 24 hours of the owner's last
// message to the Delivagh number. Outside that window Meta usually accepts the
// message and drops it later, so the window is checked here first and an
// approved template is sent instead. Until Meta has approved the templates the
// ordinary message is still tried.
const { sendWhatsApp, sendTemplate } = require('./whatsappSend');
const { alertPhone } = require('./shopSetup');

const WINDOW_MS = (24 * 60 - 10) * 60 * 1000; // ten minutes short of 24 hours, to be safe

// The wording Meta approves (category: utility, language: en). {{n}} is filled in
// from `params`, in order. `example` is what Meta's reviewers see.
const TEMPLATES = {
    owner_customer_waiting: {
        body: 'A customer needs you at {{1}}.\n\nCustomer: {{2}}\nWhat they need: {{3}}\n\nYour assistant has paused this chat. To answer, open Chats on your Delivagh dashboard, or reply here with the word reply, the customer\'s number and your message.',
        example: ['Glow Beauty Salon', '0241234567', 'Refund for a damaged item'],
    },
    owner_customer_still_waiting: {
        body: 'A customer has been waiting 30 minutes for you at {{1}}.\n\nCustomer: {{2}}\nWhat they need: {{3}}\n\nIf you have not replied 1 hour after they asked, your assistant will start helping them again with normal orders and bookings. To answer, open Chats on your Delivagh dashboard, or reply here with the word reply, the customer\'s number and your message.',
        example: ['Glow Beauty Salon', '0241234567', 'Refund for a damaged item'],
    },
    owner_new_order: {
        body: 'You have a new order at {{1}}.\n\nOrder: {{2}}\nCustomer: {{3}}\nItems: {{4}}\nTotal: GHS {{5}}\n\nOpen your Delivagh dashboard to see it.',
        example: ['Auntie Ama\'s Kitchen', '8389C52E', 'Kofi', '2x Jollof rice with chicken', '100.00'],
    },
    owner_new_booking: {
        body: 'You have a new booking at {{1}}.\n\nService: {{2}}\nCustomer: {{3}}\nTime: {{4}}\n\nOpen Bookings on your Delivagh dashboard to see it.',
        example: ['Glow Beauty Salon', 'Wash and set', 'Esi', '26 December 2026 at 17:00'],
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
 * Never throws: a failed alert must not break the customer's chat.
 */
async function alertOwner(business, text, template = null) {
    const to = alertPhone(business?.owner_phone);
    if (!to) return false;
    const plain = () => sendWhatsApp(to, text, { shared: true });
    const tpl = template && (() => sendTemplate(to, template.name, template.params.map(cleanParam), { shared: true, language: 'en' }));
    const tries = !tpl ? [plain] : windowOpen(business) ? [plain, tpl] : [tpl, plain];
    for (const send of tries) {
        try { await send(); return true; }
        catch (e) { console.error('[owner-alert]', template?.name || 'message', 'failed:', e.message); }
    }
    return false;
}

module.exports = { alertOwner, windowOpen, cleanParam, TEMPLATES };
