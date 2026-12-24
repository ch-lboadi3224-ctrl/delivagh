const axios = require('axios');
const { AsyncLocalStorage } = require('node:async_hooks');

// Which WhatsApp number a message goes out from.
//   - A reply to an incoming message goes out from the number that received it:
//     the webhook handler runs inside withSender(...) for that number.
//   - A message started by us (reminders, payment notices) passes { business }
//     and goes out from that shop's own number when it has connected one.
//   - Messages to shop owners pass { shared: true }: they come from Delivagh.
// Anything else uses the shared Delivagh number (META_PHONE_NUMBER_ID).
const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v24.0';
const senderStore = new AsyncLocalStorage();

// The Delivagh number itself. Alerts to owners come from it, so when it "writes" to
// a shop's own number that is our alert, not a customer.
const DELIVAGH_NUMBER = String(process.env.DELIVAGH_WA_NUMBER || '233276295769').replace(/\D/g, '');

function isDelivaghNumber(phone) {
    return String(phone || '').replace(/\D/g, '') === DELIVAGH_NUMBER;
}

function sharedSender() {
    return { phoneNumberId: process.env.META_PHONE_NUMBER_ID, token: process.env.META_ACCESS_TOKEN, shared: true };
}

function currentSender() {
    return senderStore.getStore() || sharedSender();
}

/** Run fn with every message it sends going out from `sender` (null = shared number). */
function withSender(sender, fn) {
    return sender ? senderStore.run(sender, fn) : fn();
}

async function resolveSender(opts = {}) {
    if (opts.shared) return sharedSender();
    if (opts.sender) return opts.sender;
    if (opts.business) {
        const { senderForBusiness } = require('./whatsappAccounts');
        const own = await senderForBusiness(opts.business).catch(e => {
            console.log('[whatsapp] own-number lookup failed, using the shared number:', e.message);
            return null;
        });
        return own || sharedSender();
    }
    return currentSender();
}

function messagesUrl(sender) {
    return `https://graph.facebook.com/${GRAPH_VERSION}/${sender.phoneNumberId}/messages`;
}

function normalizePhoneNumber(to) {
    const rawTo = String(to || '').trim();
    const withoutPrefix = rawTo.replace(/^whatsapp:\+?/i, '');
    const cleanTo = withoutPrefix.replace(/\D/g, '');
    return { rawTo, cleanTo };
}

/**
 * Send a text message.
 * opts: { business } (name or row) to send from that shop's own number,
 *       { shared: true } to send from the Delivagh number, { sender } to choose exactly.
 */
async function sendWhatsApp(to, message, opts = {}) {
    const { rawTo, cleanTo } = normalizePhoneNumber(to);
    if (!cleanTo) {
        const error = new Error('Invalid WhatsApp recipient number');
        error.details = { rawTo };
        throw error;
    }

    const sender = await resolveSender(opts);
    try {
        if (rawTo !== cleanTo) {
            console.log('sendWhatsApp recipient normalized from "' + rawTo + '" to "' + cleanTo + '"');
        }
        if (!sender.phoneNumberId || !sender.token) {
            throw new Error('META_PHONE_NUMBER_ID or META_ACCESS_TOKEN not configured');
        }

        const response = await axios.post(
            messagesUrl(sender),
            {
                messaging_product: 'whatsapp',
                to: cleanTo,
                type: 'text',
                text: { body: message }
            },
            {
                headers: {
                    Authorization: `Bearer ${sender.token}`,
                    'Content-Type': 'application/json'
                }
            }
        );
        console.log('Meta API message sent to ' + cleanTo + (sender.shared ? '' : ' from ' + sender.phoneNumberId) + ' - Response ID:', response.data?.messages?.[0]?.id);
        return response.data;
    } catch (e) {
        const metaData = e?.response?.data;
        if (metaData) {
            const metaMsg = metaData?.error?.message || metaData?.error?.error_user_msg || metaData?.message;
            console.log('Meta API error for ' + cleanTo + ':', JSON.stringify(metaData));
            throw new Error(metaMsg ? ('Meta API: ' + metaMsg) : ('Meta API failed with status ' + (e?.response?.status || '?')));
        }
        throw new Error(e?.message || 'sendWhatsApp failed');
    }
}

/** Send an approved message template (works outside the 24-hour window). params fill {{1}}, {{2}}… in its body. */
async function sendTemplate(to, name, params = [], opts = {}) {
    const { cleanTo } = normalizePhoneNumber(to);
    if (!cleanTo) throw new Error('Invalid WhatsApp recipient number');
    const sender = await resolveSender(opts);
    try {
        const { data } = await axios.post(messagesUrl(sender), {
            messaging_product: 'whatsapp', to: cleanTo, type: 'template',
            template: {
                name, language: { code: opts.language || process.env.SIGNUP_ALERT_TEMPLATE_LANG || 'en' },
                components: params.length ? [{ type: 'body', parameters: params.map(p => ({ type: 'text', text: String(p) })) }] : [],
            },
        }, { headers: { Authorization: `Bearer ${sender.token}`, 'Content-Type': 'application/json' } });
        return data;
    } catch (e) {
        const m = e?.response?.data?.error?.message;
        throw new Error(m ? 'Meta API: ' + m : (e.message || 'sendTemplate failed'));
    }
}

module.exports = { isDelivaghNumber, sendWhatsApp, sendTemplate, withSender, currentSender, sharedSender, resolveSender, messagesUrl, GRAPH_VERSION };
