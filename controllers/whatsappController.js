const supabase = require('../services/supabase');
const axios = require('axios');
const { logWebhookInbound, resolveSessionBusinessName } = require('../services/webhookInboundLog');
const { background } = require('../services/runtime');
const { checkAndMarkProcessed } = require('../services/messageDedup');
const { rememberAlert } = require('../services/ownerAlerts');
const { sendWhatsApp, isDelivaghNumber, withSender, currentSender, messagesUrl } = require('../services/whatsappSend');
const { senderForPhoneNumberId } = require('../services/whatsappAccounts');
const { routeInbound } = require('../services/inboundRouter');
const { getProfile } = require('../services/businessProfile');
const { transcribeVoiceNote, readShoppingListPhoto } = require('../services/media');

const metaMessageTail = new Map();
const lastProcessedMetaTimestamp = new Map();

function enqueueMetaMessage(fromNumber, job) {
    const key = String(fromNumber || 'unknown');
    const prev = metaMessageTail.get(key) || Promise.resolve();
    const next = prev
        .then(() => job())
        .catch((e) => console.error('enqueueMetaMessage:', e.message, e.stack));
    metaMessageTail.set(key, next);
    return next;
}

function parseMetaTimestampSec(timestampRaw) {
    if (timestampRaw == null || timestampRaw === '') return null;
    const n = Number(timestampRaw);
    return Number.isFinite(n) ? n : null;
}

function isMetaMessageTooOldForBacklog(timestampSec) {
    const raw = process.env.META_MAX_MESSAGE_AGE_SECONDS;
    if (raw === undefined || raw === '' || raw === '0') return false;
    const maxAge = parseInt(raw, 10);
    if (!Number.isFinite(maxAge) || maxAge <= 0) return false;
    if (timestampSec == null) return false;
    const nowSec = Date.now() / 1000;
    return nowSec - timestampSec > maxAge;
}

function shouldSkipOlderThanLastProcessed(fromNumber, timestampSec) {
    if (timestampSec == null) return false;
    const last = lastProcessedMetaTimestamp.get(fromNumber);
    if (last == null) return false;
    return timestampSec < last;
}

function recordProcessedMetaTimestamp(fromNumber, timestampSec) {
    if (timestampSec == null) return;
    const prev = lastProcessedMetaTimestamp.get(fromNumber);
    const next = prev == null ? timestampSec : Math.max(prev, timestampSec);
    lastProcessedMetaTimestamp.set(fromNumber, next);
}

async function dispatchMetaIncomingMessage({ fromNumber, incomingMsg, messageId, timestampSec: timestampRaw, type, mediaId, flowRegister, phoneNumberId, quotedId }) {
    // An owner alert that landed on a shop's own number. Answering it would start an
    // endless chat between that shop's assistant and the Delivagh number.
    if (isDelivaghNumber(fromNumber)) {
        console.log('Meta skip message from the Delivagh number:', messageId);
        return;
    }

    const metaTs = parseMetaTimestampSec(timestampRaw);
    const orderingSec = metaTs != null ? metaTs : Date.now() / 1000;

    if (metaTs != null && isMetaMessageTooOldForBacklog(metaTs)) {
        console.log('Meta skip backlog message (older than META_MAX_MESSAGE_AGE_SECONDS):', { messageId, metaTs, preview: String(incomingMsg || '').slice(0, 40) });
        background(logWebhookInbound({ source: 'meta', customer_phone: fromNumber, message_id: messageId || null, body: incomingMsg || '', business_name: null, outcome: 'skipped', skip_reason: 'backlog_too_old', meta_timestamp: new Date(metaTs * 1000).toISOString() }));
        return;
    }

    if (shouldSkipOlderThanLastProcessed(fromNumber, orderingSec)) {
        console.log('Meta skip out-of-order message:', { messageId, orderingSec, last: lastProcessedMetaTimestamp.get(fromNumber), preview: String(incomingMsg || '').slice(0, 40) });
        background(logWebhookInbound({ source: 'meta', customer_phone: fromNumber, message_id: messageId || null, body: incomingMsg || '', business_name: null, outcome: 'skipped', skip_reason: 'out_of_order', meta_timestamp: metaTs != null ? new Date(metaTs * 1000).toISOString() : null }));
        return;
    }

    const isNew = await checkAndMarkProcessed(messageId);
    if (!isNew) {
        background(logWebhookInbound({ source: 'meta', customer_phone: fromNumber, message_id: messageId || null, body: incomingMsg || '', business_name: null, outcome: 'skipped', skip_reason: 'duplicate_message_id', meta_timestamp: metaTs != null ? new Date(metaTs * 1000).toISOString() : null }));
        return;
    }

    return enqueueMetaMessage(fromNumber, async () => {
        try {
            await handleMetaMessage(fromNumber, incomingMsg, { messageId, timestampSec: metaTs, type, mediaId, flowRegister, phoneNumberId, quotedId });
        } finally {
            recordProcessedMetaTimestamp(fromNumber, orderingSec);
        }
    });
}

async function collectWhatsAppTextMessagesFromPayload(body) {
    const out = [];
    if (body?.object !== 'whatsapp_business_account') return out;
    for (const entry of body.entry || []) {
        for (const change of entry.changes || []) {
            const firstOfChange = out.length;
            for (const message of change.value?.messages || []) {
                // Handle interactive button/list replies
                if (message.type === 'interactive') {
                    let interactiveMsg = null;
                    if (message.interactive?.type === 'button_reply') {
                        const btnId = message.interactive.button_reply?.id || '';
                        const btnTitle = message.interactive.button_reply?.title || '';
                        interactiveMsg = btnId.replace(/^btn_\d+_/, '') || btnTitle;
                    } else if (message.interactive?.type === 'list_reply') {
                        const rowId = message.interactive.list_reply?.id || '';
                        const rowTitle = message.interactive.list_reply?.title || '';
                        // Menu navigation rows ("More", sections) are identified by their id
                        interactiveMsg = rowId.startsWith('nav:')
                            ? rowId
                            : rowTitle || rowId.replace(/^biz_\d+_/, '').replace(/_/g, ' ');
                    } else if (message.interactive?.type === 'nfm_reply') {
                        // WhatsApp Flow completion — extract response_json
                        const responseJson = message.interactive.nfm_reply?.response_json;
                        if (responseJson) {
                            try {
                                const parsed = JSON.parse(responseJson);
                                const name = parsed.full_name || parsed.name || '';
                                const email = parsed.email || '';
                                const flowToken = parsed.flow_token || '';
                                console.log('[nfm_reply] Parsed flow data:', { name, email, raw: responseJson });
                                out.push({
                                    fromNumber: 'whatsapp:+' + message.from,
                                    incomingMsg: JSON.stringify({ type: 'flow_register', name, email, flow_token: flowToken }),
                                    messageId: message.id,
                                    timestampSec: message.timestamp,
                                    type: 'flow_register'
                                });
                            } catch (parseErr) {
                                console.error('[nfm_reply] Failed to parse response_json:', parseErr.message);
                            }
                        }
                        continue;
                    }
                    if (interactiveMsg) {
                        out.push({ 
                            fromNumber: 'whatsapp:+' + message.from, 
                            incomingMsg: interactiveMsg, 
                            messageId: message.id, 
                            timestampSec: message.timestamp,
                            type: 'text'
                        });
                    }
                    continue;
                }
                
                // Handle image messages
                if (message.type === 'image') {
                    const mediaId = message.image?.id;
                    const caption = message.image?.caption || '[Image]';
                    if (mediaId) {
                        out.push({ 
                            fromNumber: 'whatsapp:+' + message.from, 
                            incomingMsg: caption,
                            messageId: message.id, 
                            timestampSec: message.timestamp,
                            type: 'image',
                            mediaId: mediaId
                        });
                    }
                    continue;
                }
                
                const base = { fromNumber: 'whatsapp:+' + message.from, messageId: message.id, timestampSec: message.timestamp };

                // Voice notes are transcribed before the bot reads them
                if (message.type === 'audio' && message.audio?.id) {
                    out.push({ ...base, incomingMsg: '[voice note]', type: 'audio', mediaId: message.audio.id });
                    continue;
                }

                // Location pins become "📍 Name, Address https://maps.google.com/?q=lat,lng"
                if (message.type === 'location' && message.location) {
                    const loc = message.location;
                    const label = [loc.name, loc.address].filter(Boolean).join(', ') || 'Shared location';
                    out.push({ ...base, incomingMsg: `📍 ${label} https://maps.google.com/?q=${loc.latitude},${loc.longitude}`, type: 'location' });
                    continue;
                }

                // Stickers and reactions need no reply
                if (message.type === 'sticker' || message.type === 'reaction') continue;

                if (message.type !== 'text') {
                    out.push({ ...base, incomingMsg: `[${message.type}]`, type: 'unsupported' });
                    continue;
                }
                const incomingMsg = message.text?.body;
                if (!incomingMsg) continue;
                out.push({ 
                    fromNumber: 'whatsapp:+' + message.from, 
                    incomingMsg, 
                    messageId: message.id, 
                    timestampSec: message.timestamp,
                    type: 'text'
                });
            }
            // The message this one answers (swipe to reply)
            const quoted = new Map((change.value?.messages || []).filter(m => m.context?.id).map(m => [m.id, m.context.id]));
            for (let i = firstOfChange; i < out.length; i++) if (quoted.has(out[i].messageId)) out[i].quotedId = quoted.get(out[i].messageId);
            // Which of our WhatsApp numbers received it (a shop may have its own number)
            const phoneNumberId = change.value?.metadata?.phone_number_id;
            if (phoneNumberId) for (let i = firstOfChange; i < out.length; i++) out[i].phoneNumberId = String(phoneNumberId);
        }
    }
    out.sort((a, b) => Number(a.timestampSec || 0) - Number(b.timestampSec || 0));
    return out;
}


const { getVendorBusinessNames, sendOrderStatusNotice } = require('../services/orderNotices');

async function notifyCustomer(req, res) {
    const { orderId, status } = req.body;

    // ── AUTHORIZATION ──
    // The order must belong to a business owned by the authenticated vendor.
    // Ownership is derived from the verified token (req.vendorUser), NOT from
    // any business identifier in the request body. The customer's phone and
    // delivery type also come from the order, never from the request.
    if (!orderId) return res.status(400).json({ error: 'orderId required' });
    try {
        const ownedNames = await getVendorBusinessNames(req.vendorUser?.id);
        const { data: ownOrder } = await supabase
            .from('orders')
            .select('business_name, customer_phone, delivery_type')
            .eq('id', orderId)
            .maybeSingle();
        if (!ownOrder || !ownedNames.includes((ownOrder.business_name || '').trim())) {
            return res.status(403).json({ error: 'Forbidden' });
        }
        if (!ownOrder.customer_phone) return res.status(400).json({ error: 'Order has no customer phone' });
    } catch (e) {
        console.log('notifyCustomer authorization error:', e.message);
        return res.status(403).json({ error: 'Forbidden' });
    }
    const result = await sendOrderStatusNotice(orderId, status);
    if (!result.success) return res.status(500).json(result);
    res.json({ success: true });
}

async function broadcastMessage(req, res) {
    const { businessName: requestedName, message } = req.body;
    if (!message) return res.status(400).json({ success: false, error: 'message required' });

    // ── AUTHORIZATION ──
    // Broadcast target is derived from the authenticated vendor's own business,
    // NOT from an arbitrary businessName in the request body. If a name is
    // supplied it must be one the vendor owns; otherwise default to their business.
    const ownedNames = await getVendorBusinessNames(req.vendorUser?.id);
    if (ownedNames.length === 0) return res.status(403).json({ success: false, error: 'Forbidden' });
    const requested = (requestedName || '').trim();
    const businessName = requested && ownedNames.includes(requested) ? requested : ownedNames[0];

    try {
        const { data: orders } = await supabase.from('orders').select('customer_phone').eq('business_name', businessName);
        if (!orders || orders.length === 0) return res.json({ success: true, sent: 0 });

        const uniquePhones = [...new Set(orders.map(o => o.customer_phone))];
        const broadcastMsg = 'DelivaGH from ' + businessName + ':\n\n' + message;
        let sent = 0;
        for (const phone of uniquePhones) {
            try {
                await sendWhatsApp(phone, broadcastMsg, { business: businessName });
                sent++;
                await new Promise(r => setTimeout(r, 500));
            } catch (e) { console.log('Broadcast error for ' + phone + ':', e.message); }
        }
        res.json({ success: true, sent, total: uniquePhones.length });
    } catch (e) {
        console.log('Broadcast error:', e.message);
        res.status(500).json({ success: false, error: e.message });
    }
}

async function updateSettings(req, res) {
    const { businessName, auto_accept, is_open, open_time, close_time } = req.body;
    try {
        const { data: existing } = await supabase.from('business_settings').select('id').eq('business_name', businessName).single();
        if (existing) {
            await supabase.from('business_settings').update({ auto_accept, is_open, open_time, close_time, updated_at: new Date().toISOString() }).eq('business_name', businessName);
        } else {
            await supabase.from('business_settings').insert([{ business_name: businessName, auto_accept, is_open, open_time, close_time }]);
        }
        res.json({ success: true });
    } catch (e) {
        console.log('Settings error:', e.message);
        res.status(500).json({ success: false, error: e.message });
    }
}

async function resyncBusinesses(req, res) {
    try {
        const { data: activeBusinesses, error: activeError } = await supabase.from('businesses').select('name,bot_greeting,status').eq('status', 'active');
        if (activeError) return res.status(500).json({ success: false, error: activeError.message });

        const records = (activeBusinesses || [])
            .filter(b => (b.name || '').trim().length > 0)
            .map(b => ({ business_name: b.name.trim(), description: b.bot_greeting || '' }));

        if (records.length === 0) return res.json({ success: true, synced: 0, totalActive: 0 });

        let synced = 0;
        const failures = [];
        const { error: upsertError } = await supabase.from('registered_businesses').upsert(records, { onConflict: 'business_name' });
        if (!upsertError) {
            synced = records.length;
            return res.json({ success: true, synced, totalActive: records.length, mode: 'bulk_upsert' });
        }

        for (const record of records) {
            const { data: existing, error: findError } = await supabase.from('registered_businesses').select('business_name').eq('business_name', record.business_name).limit(1);
            if (findError) { failures.push({ business_name: record.business_name, error: findError.message }); continue; }
            if (existing && existing.length > 0) {
                const { error: updateError } = await supabase.from('registered_businesses').update({ description: record.description }).eq('business_name', record.business_name);
                if (updateError) failures.push({ business_name: record.business_name, error: updateError.message });
                else synced += 1;
            } else {
                const { error: insertError } = await supabase.from('registered_businesses').insert([record]);
                if (insertError) failures.push({ business_name: record.business_name, error: insertError.message });
                else synced += 1;
            }
        }
        return res.json({ success: failures.length === 0, synced, totalActive: records.length, mode: 'fallback_per_record', failures });
    } catch (e) {
        return res.status(500).json({ success: false, error: e.message });
    }
}


async function sendTypingIndicator(toNumber, messageId) {
    try {
        if (!messageId) return;
        const sender = currentSender();
        await axios.post(
            messagesUrl(sender),
            {
                messaging_product: 'whatsapp',
                status: 'read',
                message_id: messageId,
                typing_indicator: { type: 'text' }
            },
            {
                headers: {
                    Authorization: `Bearer ${sender.token}`,
                    'Content-Type': 'application/json'
                }
            }
        );
        console.log('[read-receipt] Sent for message:', messageId);
    } catch (err) {
        console.error('[read-receipt] Failed:', err.message, err.response?.data ? JSON.stringify(err.response.data) : '');
    }
}

/**
 * Turn a voice note or a photo without a caption into text. Returns { text } to
 * hand to the bot, or { reply } when the bot should just answer with that.
 */
async function prepareIncomingMessage(fromNumber, incomingMsg, meta) {
    if (meta.type === 'unsupported') {
        return { reply: 'Sorry, I can only read text, voice notes, photos and locations 🙏 Please type what you need.' };
    }

    if (meta.type === 'audio') {
        try {
            const heard = await transcribeVoiceNote(meta.mediaId);
            if (!heard) return { reply: "Sorry, I couldn't understand that voice note 🙏 I can't understand Twi or other local-language voice notes yet, so please type your message." };
            await sendWhatsApp(fromNumber, `🎤 I heard: "${heard}"`);
            return { text: heard };
        } catch (e) {
            console.error('[voice] Transcription failed:', e.message);
            return { reply: "Sorry, I couldn't understand that voice note 🙏 Please type your message." };
        }
    }

    if (meta.type === 'image' && incomingMsg === '[Image]') {
        try {
            const list = await readShoppingListPhoto(meta.mediaId);
            if (!list) return { reply: "Thanks for the photo! 📸 I can read shopping lists from photos — or just type what you'd like." };
            await sendWhatsApp(fromNumber, `📝 I read your list:\n${list}`);
            return { text: list.replace(/\s*\n\s*/g, ', ') };
        } catch (e) {
            console.error('[photo] Reading failed:', e.message);
            return { reply: "Sorry, I couldn't read that photo 🙏 Please type what you need." };
        }
    }

    return { text: incomingMsg };
}

// Everything sent while handling a message goes out from the number that received it.
async function handleMetaMessage(fromNumber, incomingMsg, meta = {}) {
    let sender = null;
    try { sender = await senderForPhoneNumberId(meta.phoneNumberId); } catch (e) { console.error('[whatsapp] sender lookup failed:', e.message); }
    return withSender(sender, () => handleMetaMessageAs(fromNumber, incomingMsg, meta));
}

async function handleMetaMessageAs(fromNumber, incomingMsg, meta = {}) {
    const messageId = meta.messageId || null;
    const metaTimestampIso =
        meta.timestampSec != null && meta.timestampSec !== '' && Number.isFinite(Number(meta.timestampSec))
            ? new Date(Number(meta.timestampSec) * 1000).toISOString()
            : null;

    let reply = null;
    let outcome = 'replied';
    let errorMessage = null;

    console.log('Meta message from ' + fromNumber + ': ' + incomingMsg);
    try {
        await sendTypingIndicator(fromNumber, messageId);
        console.log('handleMetaMessage calling getBotReply for ' + fromNumber);
        const prepared = await prepareIncomingMessage(fromNumber, incomingMsg, meta);
        let after = [], aboutCustomer = null;
        if (prepared.reply != null) {
            reply = prepared.reply;
        } else {
            const routed = await routeInbound({ fromNumber, text: prepared.text, meta: { ...meta, flowRegister: meta.flowRegister || meta.type === 'flow_register' } });
            reply = routed.reply;
            after = routed.after || [];
            aboutCustomer = routed.aboutCustomer;
        }
        console.log('handleMetaMessage getBotReply completed for ' + fromNumber + ' with reply length: ' + (reply ? reply.length : 0));
        if (!reply || !String(reply).trim()) outcome = 'no_reply';
        if (reply) {
            try {
                const sentReply = await sendWhatsApp(fromNumber, reply);
                if (aboutCustomer) await rememberAlert(sentReply, aboutCustomer); // the owner can swipe on this one too
                console.log('Reply sent successfully to ' + fromNumber);
            } catch (sendError) {
                console.error('Failed to send WhatsApp reply to ' + fromNumber + ':', sendError.message);
                outcome = 'send_failed';
                errorMessage = sendError.message;
                throw sendError;
            }
        }
        // Follow-ups that must come after the reply (owner alerts, MoMo prompt)
        for (const fn of after) {
            try { await fn(); } catch (e) { console.error('[after-reply]', e.message); }
        }
    } catch (error) {
        console.error('Meta handler error:', error.message, error.stack);
        if (outcome === 'replied' || outcome === 'no_reply') {
            outcome = 'error';
            errorMessage = error.message;
        } else if (!errorMessage) {
            errorMessage = error.message;
        }
        try {
            await sendWhatsApp(fromNumber, 'Sorry, something went wrong. Please try again.');
        } catch (fallbackError) {
            console.error('Failed to send error message to ' + fromNumber + ':', fallbackError.message);
            errorMessage = (errorMessage ? errorMessage + '; ' : '') + fallbackError.message;
        }
    } finally {
        try {
            const business_name = await resolveSessionBusinessName(fromNumber);
            await logWebhookInbound({
                source: 'meta',
                customer_phone: fromNumber,
                message_id: messageId,
                body: incomingMsg || '',
                business_name,
                outcome,
                reply_preview: reply && String(reply).trim() ? reply : null,
                error_message: errorMessage,
                meta_timestamp: metaTimestampIso,
            });
        } catch (e) {
            console.warn('[webhook log meta]', e.message);
        }
    }
}

module.exports = {
    dispatchMetaIncomingMessage,
    collectWhatsAppTextMessagesFromPayload,
    notifyCustomer,
    broadcastMessage,
    updateSettings,
    resyncBusinesses
};