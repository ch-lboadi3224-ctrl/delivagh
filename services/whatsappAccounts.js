// Shops that connect their own WhatsApp number (Meta Embedded Signup).
//
// whatsapp_accounts keeps, per shop, the number's ids and the shop's access key
// (encrypted with services/secretBox.js). Only the server reads that table.
// A number can stay on the WhatsApp Business app at the same time
// ("coexistence"): the owner keeps chatting from the app, the assistant answers
// through the API, and what the owner sends from the app reaches us as
// smb_message_echoes webhooks so it shows in the dashboard's Chats.
const axios = require('axios');
const crypto = require('crypto');
const supabase = require('./supabase');
const secretBox = require('./secretBox');
const { GRAPH_VERSION, isDelivaghNumber } = require('./whatsappSend');
const { alertPhone } = require('./shopSetup');

const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
const CACHE_MS = 60 * 1000;
const cache = new Map(); // key -> { at, sender }

function forget() { cache.clear(); }

function isConfigured() {
    return !!(process.env.META_APP_ID && process.env.META_APP_SECRET && process.env.META_ES_CONFIG_ID && secretBox.isConfigured());
}

function toSender(row) {
    if (!row || row.status !== 'connected' || !row.access_token) return null;
    return { phoneNumberId: String(row.phone_number_id), token: secretBox.open(row.access_token), businessName: row.business_name, shared: false };
}

async function cached(key, load) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.sender;
    const sender = await load();
    cache.set(key, { at: Date.now(), sender });
    return sender;
}

/** The shop's own number, or null when it uses the shared Delivagh number. */
async function senderForBusiness(business) {
    const name = typeof business === 'string' ? business : business?.name;
    if (!name) return null;
    return cached('b:' + name, async () => {
        const { data } = await supabase.from('whatsapp_accounts').select('*')
            .eq('business_name', name).eq('status', 'connected').maybeSingle();
        return toSender(data);
    });
}

/** The number that received a webhook, or null for the shared number. */
async function senderForPhoneNumberId(phoneNumberId) {
    if (!phoneNumberId || String(phoneNumberId) === String(process.env.META_PHONE_NUMBER_ID)) return null;
    return cached('p:' + phoneNumberId, async () => {
        const { data } = await supabase.from('whatsapp_accounts').select('*')
            .eq('phone_number_id', String(phoneNumberId)).eq('status', 'connected').maybeSingle();
        return toSender(data);
    });
}

function graphError(e, step) {
    const m = e?.response?.data?.error?.error_user_msg || e?.response?.data?.error?.message || e.message;
    const err = new Error(`${step}: ${m}`);
    err.status = 502;
    return err;
}

/** Public facts about a connected number, for the dashboard (never the key). */
function publicAccount(row) {
    if (!row) return null;
    return {
        status: row.status,
        display_phone_number: row.display_phone_number,
        verified_name: row.verified_name,
        coexistence: !!row.coexistence,
        connected_at: row.connected_at,
        disconnected_at: row.disconnected_at,
        last_error: row.last_error,
    };
}

async function accountFor(businessName) {
    const { data } = await supabase.from('whatsapp_accounts').select('*').eq('business_name', businessName).maybeSingle();
    return data || null;
}

/**
 * Finish Embedded Signup for a shop.
 * code: from FB.login (lives 5 minutes); phoneNumberId / wabaId: from the
 * WA_EMBEDDED_SIGNUP message; coexistence: the flow ended with
 * FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING (the number stays on the Business app).
 */
async function connectAccount({ business, code, phoneNumberId, wabaId, coexistence = false }) {
    if (!isConfigured()) {
        const err = new Error('Own-number connection is not switched on yet');
        err.status = 503;
        throw err;
    }
    if (!/^\d+$/.test(String(phoneNumberId || '')) || !/^\d+$/.test(String(wabaId || '')) || !code) {
        const err = new Error('Missing details from WhatsApp. Please try connecting again.');
        err.status = 400;
        throw err;
    }
    phoneNumberId = String(phoneNumberId);
    wabaId = String(wabaId);

    // Another shop already uses this number?
    const { data: taken } = await supabase.from('whatsapp_accounts').select('business_name, status')
        .eq('phone_number_id', phoneNumberId).maybeSingle();
    if (taken && taken.business_name !== business.name && taken.status === 'connected') {
        const err = new Error('This WhatsApp number is already connected to another shop on Delivagh.');
        err.status = 409;
        throw err;
    }

    // 1. Code -> the shop's access key
    let token;
    try {
        const { data } = await axios.get(`${GRAPH}/oauth/access_token`, {
            params: { client_id: process.env.META_APP_ID, client_secret: process.env.META_APP_SECRET, code },
        });
        token = data?.access_token;
    } catch (e) { throw graphError(e, 'Could not finish sign-in with Meta'); }
    if (!token) throw graphError(new Error('no access key returned'), 'Could not finish sign-in with Meta');
    const auth = { headers: { Authorization: `Bearer ${token}` } };

    // 2. Send this shop's messages to our webhook
    try {
        await axios.post(`${GRAPH}/${wabaId}/subscribed_apps`, {}, auth);
    } catch (e) { throw graphError(e, 'Could not link the WhatsApp account to Delivagh'); }

    // 3. Facts about the number (and whether it is on the Business app)
    let info = {};
    try {
        ({ data: info } = await axios.get(`${GRAPH}/${phoneNumberId}`, {
            ...auth, params: { fields: 'display_phone_number,verified_name,is_on_biz_app,platform_type' },
        }));
    } catch (e) { console.log('[whatsapp-accounts] number lookup failed:', e?.response?.data?.error?.message || e.message); }
    const onApp = !!(coexistence || info?.is_on_biz_app);

    // 4. A number that is not on the Business app must be registered for the API.
    //    A Business-app number is already registered and must not be.
    let pin = null;
    if (!onApp) {
        // Without the app nobody can read messages on this number, so alerts need another phone.
        const own = alertPhone(info?.display_phone_number);
        if (own && own === alertPhone(business.owner_phone)) {
            const err = new Error('Your number for alerts is this same number, and you could not read alerts there. Save a different number for alerts first, then connect again.');
            err.status = 409;
            throw err;
        }
        pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        try {
            await axios.post(`${GRAPH}/${phoneNumberId}/register`, { messaging_product: 'whatsapp', pin }, auth);
        } catch (e) { throw graphError(e, 'Could not switch the number on for the assistant'); }
    }

    const now = new Date().toISOString();
    const row = {
        business_name: business.name,
        business_id: business.id != null ? String(business.id) : null,
        waba_id: wabaId,
        phone_number_id: phoneNumberId,
        display_phone_number: info?.display_phone_number || null,
        verified_name: info?.verified_name || null,
        coexistence: onApp,
        access_token: secretBox.seal(token),
        pin: pin ? secretBox.seal(pin) : null,
        status: 'connected',
        connected_at: now,
        disconnected_at: null,
        last_error: null,
        updated_at: now,
    };
    const { error } = await supabase.from('whatsapp_accounts').upsert(row, { onConflict: 'business_name' });
    if (error) throw new Error('Could not save the connection: ' + error.message);
    const { error: bizErr } = await supabase.from('businesses').update({ whatsapp_phone_number_id: phoneNumberId }).eq('name', business.name);
    if (bizErr) throw new Error('Could not save the connection: ' + bizErr.message);
    forget();
    return publicAccount(row);
}

/** Stop using the shop's own number; its messages go back to the shared number. */
async function disconnectAccount(business, reason = null) {
    const row = await accountFor(business.name);
    if (!row) return null;
    if (row.status === 'connected' && row.access_token) {
        // Best effort: stop Meta sending this shop's messages to us.
        try {
            await axios.delete(`${GRAPH}/${row.waba_id}/subscribed_apps`, { headers: { Authorization: `Bearer ${secretBox.open(row.access_token)}` } });
        } catch (e) { console.log('[whatsapp-accounts] unsubscribe failed:', e?.response?.data?.error?.message || e.message); }
    }
    const now = new Date().toISOString();
    const update = { status: 'disconnected', access_token: null, disconnected_at: now, last_error: reason, updated_at: now };
    await supabase.from('whatsapp_accounts').update(update).eq('business_name', business.name);
    await supabase.from('businesses').update({ whatsapp_phone_number_id: null }).eq('name', business.name);
    forget();
    return publicAccount({ ...row, ...update });
}

// ── Webhook events that are about the account, not a customer message ──

async function businessNameForNumber(phoneNumberId) {
    if (!phoneNumberId) return null;
    const { data } = await supabase.from('businesses').select('name').eq('whatsapp_phone_number_id', String(phoneNumberId)).maybeSingle();
    return data?.name || null;
}

function echoText(m) {
    if (m.type === 'text') return m.text?.body || '';
    const caption = m[m.type]?.caption;
    return `[${m.type}]` + (caption ? ' ' + caption : '');
}

/**
 * smb_message_echoes: the owner wrote to a customer from the WhatsApp Business
 * app. Log it in Chats and let the owner keep the chat (the bot stays quiet
 * until the owner hands it back).
 */
async function handleMessageEchoes(value) {
    const { getConversation, logMessage, ownerAnswers } = require('./agent/conversations');
    const name = await businessNameForNumber(value?.metadata?.phone_number_id);
    if (!name) return 0;
    let logged = 0;
    for (const m of value.message_echoes || []) {
        const to = String(m.to || '').replace(/\D/g, '');
        if (!to || isDelivaghNumber(to)) continue; // the owner answering an alert is not a customer chat
        const conv = await getConversation(name, 'whatsapp:+' + to);
        await ownerAnswers(conv, 'Owner replied in the WhatsApp Business app');
        await logMessage(conv, { direction: 'out', sender: 'owner', body: echoText(m), meta: { source: 'business_app', message_id: m.id } });
        logged++;
    }
    return logged;
}

const OFFBOARD_EVENTS = new Set(['PARTNER_REMOVED', 'ACCOUNT_OFFBOARDED', 'ACCOUNT_DELETED']);

async function handleAccountUpdate(wabaId, value) {
    const event = String(value?.event || '');
    if (!OFFBOARD_EVENTS.has(event) || !wabaId) return 0;
    const { data: rows } = await supabase.from('whatsapp_accounts').select('business_name').eq('waba_id', String(wabaId)).eq('status', 'connected');
    for (const r of rows || []) await disconnectAccount({ name: r.business_name }, 'Disconnected on WhatsApp: ' + event);
    return (rows || []).length;
}

/** Handles the account-level parts of a webhook body. Customer messages are left to the normal handler. */
async function handleAccountWebhook(body) {
    if (body?.object !== 'whatsapp_business_account') return;
    for (const entry of body.entry || []) {
        for (const change of entry.changes || []) {
            try {
                if (change.field === 'smb_message_echoes') await handleMessageEchoes(change.value);
                else if (change.field === 'account_update') await handleAccountUpdate(entry.id, change.value);
            } catch (e) {
                console.error('[whatsapp-accounts] webhook', change.field, e.message);
            }
        }
    }
}

module.exports = {
    isConfigured, senderForBusiness, senderForPhoneNumberId, connectAccount, disconnectAccount,
    accountFor, publicAccount, handleAccountWebhook, forget,
};
