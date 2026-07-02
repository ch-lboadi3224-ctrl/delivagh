const supabase = require('../services/supabase');
const axios = require('axios');
const { logWebhookInbound, resolveSessionBusinessName } = require('../services/webhookInboundLog');
const { checkAndMarkProcessed } = require('../services/messageDedup');
const { processConversation } = require('../services/conversationEngine');
const { sendWhatsApp } = require('../services/whatsappSend');
const { getBotReply } = require('./getBotReply_new');
const { processMessage, forceOrderCompletionGroq } = require('../services/ai');
const { tryProcessFeedbackMessage } = require('../services/feedbackHandler');
// ── INTERACTIVE BUTTONS HELPER ──
async function sendInteractiveButtons(to, bodyText, buttons) {
    const phoneToken = process.env.META_PHONE_NUMBER_ID;
    const accessToken = process.env.META_ACCESS_TOKEN;
    const recipient = String(to).replace(/^whatsapp:/i, '').replace(/\D/g, '');
    try {
        const safeBody = String(bodyText || '').slice(0, 1024).trim();
        const safeButtons = buttons.map((btn, i) => ({
            type: 'reply',
            reply: {
                id: ('btn_' + i + '_' + btn.id).slice(0, 256),
                title: String(btn.title).slice(0, 20).trim()
            }
        }));
        if (!safeBody) return false;
        const payload = {
            messaging_product: 'whatsapp',
            to: recipient,
            type: 'interactive',
            interactive: {
                type: 'button',
                body: { text: safeBody },
                action: { buttons: safeButtons }
            }
        };
        console.log('[buttons] sending to', recipient, 'buttons:', safeButtons.map(b => b.reply.title));
        const response = await fetch(
            `https://graph.facebook.com/v19.0/${phoneToken}/messages`,
            {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            }
        );
        const data = await response.json();
        if (!response.ok) { console.error('[buttons] Meta error:', JSON.stringify(data)); return false; }
        console.log('[buttons] sent ok, id:', data?.messages?.[0]?.id);
        return true;
    } catch (e) {
        console.error('[buttons] fetch error:', e.message);
        return false;
    }
}

// ── INTERACTIVE LIST MESSAGE HELPER ──
async function sendInteractiveList(to, bodyText, buttonLabel, sections) {
    const phoneToken = process.env.META_PHONE_NUMBER_ID;
    const accessToken = process.env.META_ACCESS_TOKEN;
    const recipient = String(to).replace(/^whatsapp:/i, '').replace(/\D/g, '');
    try {
        const payload = {
            messaging_product: 'whatsapp',
            to: recipient,
            type: 'interactive',
            interactive: {
                type: 'list',
                body: { text: String(bodyText).slice(0, 1024).trim() },
                action: {
                    button: String(buttonLabel).slice(0, 20),
                    sections: sections
                }
            }
        };
        console.log('[list] sending to', recipient);
        const response = await fetch(
            `https://graph.facebook.com/v19.0/${phoneToken}/messages`,
            {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            }
        );
        const data = await response.json();
        if (!response.ok) { console.error('[list] Meta error:', JSON.stringify(data)); return false; }
        console.log('[list] sent ok');
        return true;
    } catch (e) {
        console.error('[list] fetch error:', e.message);
        return false;
    }
}

// ── BUSINESS SELECTION HELPER ──
async function sendBusinessSelection(fromNumber, businesses, isReset = false) {
    const greeting = isReset ? 'Welcome to DelivaGH! 🚀\n\n' : '';
    
    // If 3 or fewer businesses, use buttons
    if (businesses.length <= 3) {
        const buttons = businesses.map((biz, i) => ({
            id: 'biz_' + i + '_' + biz.business_name.replace(/\s+/g, '_').toLowerCase(),
            title: biz.business_name.slice(0, 20) // WhatsApp limit: 20 chars
        }));
        
        const buttonsSent = await sendInteractiveButtons(
            fromNumber,
            greeting + 'Please select a business:',
            buttons
        );
        
        if (buttonsSent) return '[INTERACTIVE_SENT]';
    }
    
    // If more than 3 businesses, use list
    if (businesses.length > 3) {
        const rows = businesses.map((biz, i) => ({
            id: 'biz_' + i + '_' + biz.business_name.replace(/\s+/g, '_').toLowerCase(),
            title: biz.business_name.slice(0, 24), // WhatsApp limit: 24 chars
            description: (biz.description || '').slice(0, 72) // WhatsApp limit: 72 chars
        }));
        
        const listSent = await sendInteractiveList(
            fromNumber,
            greeting + 'Please select a business:',
            'Select Business',
            [{ title: 'Available Businesses', rows: rows }]
        );
        
        if (listSent) return '[INTERACTIVE_SENT]';
    }
    
    // Fallback to text
    let bizList = greeting + 'Please select a business:\n\n';
    businesses.forEach((biz, index) => {
        bizList += (index + 1) + '. ' + biz.business_name + '\n';
        if (biz.description) bizList += '   ' + biz.description + '\n';
        bizList += '\n';
    });
    return bizList + 'Reply with the number or name of the business';
}


const { detectAndSaveCorrection, trackPopularItem, trackFrequentQuestion } = require('../services/learningService');
const { extractQuantity } = require('../utils/quantityExtractor'); // FIX 1
const {
    normalizeTypos,
    sanitizeUserInput,
    extractDeliveryAddressText,
    assistantAskedForDeliveryAddress,
    assistantAskedForContactPhone,
    sanitizeBotReply,
    normalizeMoneyDisplay,
    logBotIntent
} = require('../services/botHelpers');
const Groq = require('groq-sdk');
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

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

async function dispatchMetaIncomingMessage({ fromNumber, incomingMsg, messageId, timestampSec: timestampRaw, type, mediaId, flowRegister }) {
    const metaTs = parseMetaTimestampSec(timestampRaw);
    const orderingSec = metaTs != null ? metaTs : Date.now() / 1000;

    if (metaTs != null && isMetaMessageTooOldForBacklog(metaTs)) {
        console.log('Meta skip backlog message (older than META_MAX_MESSAGE_AGE_SECONDS):', { messageId, metaTs, preview: String(incomingMsg || '').slice(0, 40) });
        logWebhookInbound({ source: 'meta', customer_phone: fromNumber, message_id: messageId || null, body: incomingMsg || '', business_name: null, outcome: 'skipped', skip_reason: 'backlog_too_old', meta_timestamp: new Date(metaTs * 1000).toISOString() }).catch(() => { });
        return;
    }

    if (shouldSkipOlderThanLastProcessed(fromNumber, orderingSec)) {
        console.log('Meta skip out-of-order message:', { messageId, orderingSec, last: lastProcessedMetaTimestamp.get(fromNumber), preview: String(incomingMsg || '').slice(0, 40) });
        logWebhookInbound({ source: 'meta', customer_phone: fromNumber, message_id: messageId || null, body: incomingMsg || '', business_name: null, outcome: 'skipped', skip_reason: 'out_of_order', meta_timestamp: metaTs != null ? new Date(metaTs * 1000).toISOString() : null }).catch(() => { });
        return;
    }

    const isNew = await checkAndMarkProcessed(messageId);
    if (!isNew) {
        logWebhookInbound({ source: 'meta', customer_phone: fromNumber, message_id: messageId || null, body: incomingMsg || '', business_name: null, outcome: 'skipped', skip_reason: 'duplicate_message_id', meta_timestamp: metaTs != null ? new Date(metaTs * 1000).toISOString() : null }).catch(() => { });
        return;
    }

    return enqueueMetaMessage(fromNumber, async () => {
        try {
            await handleMetaMessage(fromNumber, incomingMsg, false, { messageId, timestampSec: metaTs, type, mediaId, flowRegister });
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
                        interactiveMsg = rowTitle || rowId.replace(/^biz_\d+_/, '').replace(/_/g, ' ');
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
                
                if (message.type !== 'text') continue;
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
        }
    }
    out.sort((a, b) => Number(a.timestampSec || 0) - Number(b.timestampSec || 0));
    return out;
}

function isExplicitMenuKeyword(msgLower) {
    const t = (msgLower || '').trim().toLowerCase();
    if (!t) return false;
    if (t === 'menu' || t === 'food menu' || t === 'show menu' || t === 'see menu') return true;
    if (/^(what'?s? (on )?the menu|list menu|items|catalogue|catalog)$/i.test(t)) return true;
    if (/^(show|see|view)\s+(the\s+)?(food\s+)?menu$/i.test(t)) return true;
    return false;
}

async function resolveNameFromReply(incomingMsg, prevName) {
    const t = incomingMsg.trim().toLowerCase();
    const AFFIRM = /^(yes+|yeah+|yep+|yh|y|sure|correct|right|ok+|okay|same|exactly|that'?s me|thats me|true|affirmative|uh huh|mhm|yea+|yas+|yass+|for sure|of course|absolutely|indeed|confirm(ed)?|👍|✅|correct|right|it'?s me|still me|still (the )?same)\.?$/i;
    if (AFFIRM.test(t)) return prevName;
    try {
        const response = await groq.chat.completions.create({
            model: 'llama-3.3-70b-versatile',
            max_tokens: 10,
            messages: [
                {
                    role: 'system',
                    content: `You determine if a WhatsApp customer is confirming their existing name or providing a new name.
The bot asked: "Are you still ${prevName}?"
The customer replied: "${incomingMsg}"
Reply with ONLY one word: CONFIRM if they are confirming they are still ${prevName}, or NEW if they are giving a different name.`
                },
                { role: 'user', content: incomingMsg }
            ]
        });
        const decision = response.choices[0].message.content.trim().toUpperCase();
        if (decision.includes('CONFIRM')) return prevName;
        
        // Customer is providing a new name - extract it using AI
        console.log('[name-resolve] Customer providing new name, extracting from:', incomingMsg);
        return await extractNameFromMessage(incomingMsg);
    } catch (e) {
        console.log('resolveNameFromReply AI error:', e.message);
        return t.length <= 4 ? prevName : incomingMsg.trim();
    }
}

// Get most recent customer name from both sessions and orders
async function getMostRecentCustomerName(fromNumber, businessName) {
    // First, check if there's a CURRENT active session with a name
    // (This handles the case where customer just updated their name in this session)
    const { data: currentSession } = await supabase
        .from('customer_sessions')
        .select('customer_name, created_at')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .not('customer_name', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1);
    
    // Check orders for most recent completed order name
    const { data: recentOrder } = await supabase
        .from('orders')
        .select('customer_name, created_at')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .not('customer_name', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1);
    
    // If there's a current session with a name, check if it's from today
    // (Sessions are typically cleared after orders, so a session with a name means it's recent)
    if (currentSession && currentSession.length > 0) {
        const sessionTime = new Date(currentSession[0].created_at);
        const hoursSinceSession = (Date.now() - sessionTime.getTime()) / (1000 * 60 * 60);
        
        // If session is less than 24 hours old, prioritize it over orders
        // (This means customer recently updated their name)
        if (hoursSinceSession < 24) {
            console.log('[name-lookup] Using recent session name:', currentSession[0].customer_name, '(', hoursSinceSession.toFixed(1), 'hours old)');
            return currentSession[0].customer_name;
        }
    }
    
    // Otherwise, use the most recent order name
    if (recentOrder && recentOrder.length > 0) {
        console.log('[name-lookup] Using order name:', recentOrder[0].customer_name);
        return recentOrder[0].customer_name;
    }
    
    // Fallback to session name if no orders exist
    if (currentSession && currentSession.length > 0) {
        console.log('[name-lookup] Using session name (no orders):', currentSession[0].customer_name);
        return currentSession[0].customer_name;
    }
    
    console.log('[name-lookup] No previous name found');
    return null;
}


async function extractNameFromMessage(incomingMsg) {
    const trimmed = incomingMsg.trim();
    
    // If it's a simple single word, use it as-is
    if (!/\s/.test(trimmed) && trimmed.length <= 20) {
        return trimmed;
    }
    
    // Use AI to extract the actual name from natural language
    try {
        const response = await groq.chat.completions.create({
            model: 'llama-3.3-70b-versatile',
            max_tokens: 20,
            messages: [
                {
                    role: 'system',
                    content: `Extract ONLY the person's name from their message. Return just the name, nothing else.

Examples:
"no I am Leonard" → "Leonard"
"my name is John" → "John"
"call me Mike" → "Mike"
"it's Sarah" → "Sarah"
"I'm David" → "David"
"Kwame" → "Kwame"

Customer message: "${incomingMsg}"

Reply with ONLY the name:`
                },
                { role: 'user', content: incomingMsg }
            ]
        });
        const extractedName = response.choices[0].message.content.trim();
        console.log('[name-extract] Input:', incomingMsg, '→ Extracted:', extractedName);
        return extractedName;
    } catch (e) {
        console.log('[name-extract] AI error, using full message:', e.message);
        return trimmed;
    }
}

async function buildMenuReplyForBusiness(businessName, fromNumber) {
    const { data: menuItems, error: menuError } = await supabase
        .from('menus')
        .select('*')
        .eq('business_name', businessName)
        .eq('available', true);

    if (menuError) console.log('buildMenuReply fetch error:', menuError.message);
    console.log('buildMenuReply items for', businessName, ':', menuItems?.length || 0);

    if (!menuItems || menuItems.length === 0) {
        return 'No menu items are available for *' + businessName + '* yet. Please try again later or type *BACK* to choose another business.';
    }
    
    // Build interactive list sections (max 10 items per section)
    const sections = [];
    const itemsPerSection = 10;
    
    for (let i = 0; i < menuItems.length; i += itemsPerSection) {
        const sectionItems = menuItems.slice(i, i + itemsPerSection);
        const rows = sectionItems.map((item, idx) => {
            const globalIdx = i + idx;
            return {
                id: 'item_' + globalIdx + '_' + item.item_name.replace(/\s+/g, '_').toLowerCase(),
                title: item.item_name.slice(0, 24), // WhatsApp limit: 24 chars
                description: ('GHS ' + parseFloat(item.item_price).toFixed(2) + (item.item_description ? ' - ' + item.item_description : '')).slice(0, 72) // WhatsApp limit: 72 chars
            };
        });
        
        sections.push({
            title: menuItems.length > itemsPerSection ? 'Menu (Part ' + (Math.floor(i / itemsPerSection) + 1) + ')' : 'Menu Items',
            rows: rows
        });
    }
    
    console.log('[menu] Built', sections.length, 'sections with', menuItems.length, 'total items');
    
    // Send interactive list
    const listSent = await sendInteractiveList(
        fromNumber,
        '📋 *' + businessName + ' — Menu*\n\nBrowse our items below and select what you\'d like to order!',
        'View Menu',
        sections
    );
    
    if (listSent) {
        console.log('[menu] Interactive list sent successfully');
        return '[INTERACTIVE_LIST_SENT]'; // Special marker
    } else {
        console.log('[menu] Interactive list failed, falling back to text menu');
        // Fallback to text menu if list fails
        let out = '📋 *' + businessName + ' — Menu*\n\n';
        menuItems.forEach((item, i) => {
            out += (i + 1) + '. ' + item.item_name;
            out += ' — GHS ' + parseFloat(item.item_price).toFixed(2);
            if (item.item_description) out += '\n   ' + item.item_description;
            out += '\n';
        });
        out += '\nTell me what you\'d like to order!';
        return out;
    }
}

async function getBusinessSettings(businessName) {
    const { data } = await supabase
        .from('business_settings')
        .select('*')
        .eq('business_name', businessName)
        .single();
    return data || { auto_accept: false, is_open: true, open_time: '08:00', close_time: '22:00' };
}

async function getBusinessAiContext(businessName) {
    const name = String(businessName || '').trim();
    if (!name) return '';
    let { data, error } = await supabase
        .from('businesses')
        .select('business_context, bot_greeting, delivery_zones')
        .eq('name', name)
        .limit(1);
    if ((!data || !data.length) && !error) {
        const r2 = await supabase
            .from('businesses')
            .select('business_context, bot_greeting, delivery_zones')
            .ilike('name', name)
            .limit(1);
        data = r2.data;
        error = r2.error;
    }
    if (error || !data || !data.length) return '';
    const row = data[0];
    const primary = (row.business_context && String(row.business_context).trim()) || '';
    if (primary) return primary;
    const bits = [];
    if (row.bot_greeting && String(row.bot_greeting).trim()) bits.push('Welcome / style: ' + String(row.bot_greeting).trim());
    if (row.delivery_zones && String(row.delivery_zones).trim()) bits.push('Areas we mention for delivery or pickup: ' + String(row.delivery_zones).trim());
    return bits.join('\n');
}

async function resolveCustomerNameForOrder(fromNumber, businessName, sessionNameHint) {
    const { data: sessRows } = await supabase
        .from('customer_sessions')
        .select('customer_name')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .not('customer_name', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1);
    const fromSession = sessRows?.[0]?.customer_name;
    if (fromSession && String(fromSession).trim()) return String(fromSession).trim();
    if (sessionNameHint && String(sessionNameHint).trim()) return String(sessionNameHint).trim();
    const { data: ordRows } = await supabase
        .from('orders')
        .select('customer_name')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .not('customer_name', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1);
    const fromOrders = ordRows?.[0]?.customer_name;
    if (fromOrders && String(fromOrders).trim()) return String(fromOrders).trim();
    return null;
}

function resolveContactPhoneForOrder(fromNumber, contactHint) {
    const waDigits = fromNumber.replace('whatsapp:', '').replace('+', '').replace(/\D/g, '');
    if (contactHint == null || contactHint === '') return waDigits;
    const raw = String(contactHint).trim();
    const lower = raw.toLowerCase();
    if (lower === 'same' || lower === 'yes' || lower === 'y' || lower === 'this' || lower === 'whatsapp' || lower === 'ok') return waDigits;
    const digits = raw.replace(/\D/g, '');
    return digits || waDigits;
}

function normalizeOrderItemsForDedup(items) {
    return String(items || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

async function findRecentDuplicateOrder({ customerPhone, businessName, items }) {
    const cutoffIso = new Date(Date.now() - 60 * 1000).toISOString();
    const targetItems = normalizeOrderItemsForDedup(items);
    const { data: recentOrders, error } = await supabase
        .from('orders')
        .select('id,items,created_at')
        .eq('customer_phone', customerPhone)
        .eq('business_name', businessName)
        .gte('created_at', cutoffIso)
        .order('created_at', { ascending: false })
        .limit(10);

    if (error) {
        console.log('Recent duplicate check error:', error.message);
        return null;
    }

    return (recentOrders || []).find((row) => normalizeOrderItemsForDedup(row.items) === targetItems) || null;
}

function stripLabeledJsonObjects(text, label) {
    const prefix = label + ':';
    let result = text;
    let idx = result.indexOf(prefix);
    while (idx !== -1) {
        let pos = idx + prefix.length;
        while (pos < result.length && /\s/.test(result[pos])) pos++;
        if (result[pos] !== '{') { idx = result.indexOf(prefix, idx + 1); continue; }
        let depth = 0;
        let end = -1;
        for (let j = pos; j < result.length; j++) {
            const c = result[j];
            if (c === '{') depth++;
            else if (c === '}') { depth--; if (depth === 0) { end = j + 1; break; } }
        }
        if (end === -1) { idx = result.indexOf(prefix, idx + 1); continue; }
        result = result.slice(0, idx) + result.slice(end);
        idx = result.indexOf(prefix);
    }
    return result;
}

function extractLabeledJsonPayload(text, label) {
    const prefix = label + ':';
    const idx = text.indexOf(prefix);
    if (idx === -1) return null;
    let pos = idx + prefix.length;
    while (pos < text.length && /\s/.test(text[pos])) pos++;
    if (text[pos] !== '{') return null;
    let depth = 0;
    for (let j = pos; j < text.length; j++) {
        const c = text[j];
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) return text.slice(pos, j + 1); }
    }
    return null;
}

function cleanAiReplyForUser(aiResponse) {
    let s = stripLabeledJsonObjects(aiResponse, 'CART_UPDATE');
    s = stripLabeledJsonObjects(s, 'ORDER');
    return s
        .replace(/\{[\s\S]*?\}/g, '')
        .replace(/\[[\s\S]*?\]/g, '')
        .replace(/CUSTOMER'S CURRENT CART:[\s\S]*?(?=\n\n|\n[A-Z]|$)/g, '')
        .replace(/MENU:[\s\S]*?(?=\n\n|\n[A-Z]|$)/g, '')
        .replace(/Cart Total:.*$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

async function persistCheckoutPhase(fromNumber, businessName, cleanAssistantText, rawAiResponse) {
    try {
        if (rawAiResponse.includes('ORDER:')) {
            await supabase.from('customer_sessions').update({ checkout_phase: null, draft_delivery_address: null }).eq('customer_phone', fromNumber).eq('business_name', businessName);
            return;
        }
        let phase = null;
        if (assistantAskedForDeliveryAddress(cleanAssistantText)) phase = 'awaiting_delivery_address';
        else if (assistantAskedForContactPhone(cleanAssistantText)) phase = 'awaiting_contact_phone';
        else if (/reply 1 or 2/i.test(cleanAssistantText) && /momo|cash|pay on/i.test(cleanAssistantText)) phase = 'awaiting_payment_method';
        await supabase.from('customer_sessions').update({ checkout_phase: phase }).eq('customer_phone', fromNumber).eq('business_name', businessName);
    } catch (e) {
        console.log('persistCheckoutPhase:', e.message);
    }
}

function isShortAffirmation(text) {
    const t = (text || '').trim();
    return /^(okay|ok|k\.?|yes|yeah|yep|yup|sure|go ahead|fine|confirm|proceed|alright|all good|👍|✅)\.?$/i.test(t);
}

function botSoundedReadyToPlace(lastBotText) {
    if (!lastBotText) return false;
    return /(i'?ll\s+place|i\s+will\s+place|finalize\s+your\s+order|plac(e|ing)\s+(the\s+)?order|order\s+summary|here'?s\s+the\s+order|submitted|successfully\s+(placed|submitted)|order\s+has\s+been\s+(placed|sent)|we'?ll\s+use\s+this\s+whatsapp|use\s+this\s+whatsapp\s+number)/i.test(lastBotText);
}

function messageLooksLikePhoneNumber(text) {
    const digits = String(text || '').replace(/\D/g, '');
    return digits.length >= 9 && digits.length <= 15;
}

function botCommittedToPlacingInThisResponse(rawAiText) {
    if (!rawAiText) return false;
    const t = rawAiText.toLowerCase();
    return (
        /\bi'?ll\s+go\s+ahead\s+and\s+place\b/.test(t) ||
        /\bi'?ll\s+place\s+your\s+order\b/.test(t) ||
        /\bi\s+will\s+place\s+your\s+order\b/.test(t) ||
        /\bgo\s+ahead\s+and\s+place\s+your\s+order\b/.test(t) ||
        /\bplacing\s+your\s+order\s+now\b/.test(t) ||
        /\border\s+has\s+been\s+placed\b/.test(t) ||
        /\bwe('?ve| have)\s+(successfully\s+)?placed\s+your\s+order\b/.test(t) ||
        /\bwe'?ll\s+use\s+this\s+number\s+to\s+reach\b/.test(t) ||
        /\bwe'?ll\s+use\s+this\s+whatsapp\s+number\b/.test(t) ||
        /\buse\s+this\s+whatsapp\s+number\s+for\s+any\s+updates\b/.test(t) ||
        /\buse\s+.{0,30}\s+as\s+your\s+contact\s+number\b/.test(t) ||
        /\bi'?ll\s+go\s+ahead\s+and\s+finalize\b/.test(t) ||
        /\bfinali[sz]ing\s+your\s+order\b/.test(t) ||
        /\bsubmitting\s+your\s+order\b/.test(t) ||
        /\border\s+is\s+being\s+(placed|submitted|processed)\b/.test(t) ||
        /\byour\s+order\s+is\s+now\s+(being\s+)?placed\b/.test(t) ||
        /\bi'?ll\s+go\s+ahead\s+and\s+place\s+it\b/.test(t)
    );
}

function isBusinessOpen(settings) {
    if (!settings.is_open) return false;
    const now = new Date();
    const ghanaTime = new Date(now.toLocaleString('en-US', { timeZone: 'Africa/Accra' }));
    const currentMinutes = ghanaTime.getHours() * 60 + ghanaTime.getMinutes();
    const [openH, openM] = settings.open_time.split(':').map(Number);
    const [closeH, closeM] = settings.close_time.split(':').map(Number);
    const openMinutes = openH * 60 + openM;
    const closeMinutes = closeH * 60 + closeM;
    if (closeMinutes < openMinutes) return currentMinutes >= openMinutes || currentMinutes < closeMinutes;
    return currentMinutes >= openMinutes && currentMinutes < closeMinutes;
}

// ── TRACK CUSTOMER FAVORITES ──
async function trackCustomerFavorites(customerPhone, businessName, orderItems) {
    try {
        // Parse order items to extract individual items
        // Format: "2x Jollof Rice - GHS 70.00, 1x Chicken - GHS 30.00"
        const itemMatches = orderItems.match(/\d+x\s+([^-]+)/g) || [];
        
        for (const match of itemMatches) {
            const itemName = match.replace(/^\d+x\s+/, '').trim();
            
            // Check if favorite already exists
            const { data: existing } = await supabase
                .from('customer_favorites')
                .select('*')
                .eq('customer_phone', customerPhone)
                .eq('business_name', businessName)
                .eq('item_name', itemName)
                .maybeSingle();
            
            if (existing) {
                // Increment order count
                await supabase
                    .from('customer_favorites')
                    .update({ 
                        order_count: existing.order_count + 1,
                        last_ordered: new Date().toISOString()
                    })
                    .eq('id', existing.id);
            } else {
                // Create new favorite entry
                await supabase
                    .from('customer_favorites')
                    .insert([{
                        customer_phone: customerPhone,
                        business_name: businessName,
                        item_name: itemName,
                        order_count: 1,
                        last_ordered: new Date().toISOString()
                    }]);
            }
        }
        console.log('[favorites] Tracked items for', customerPhone);
    } catch (e) {
        console.log('[favorites] Error tracking:', e.message);
    }
}

// ── GET CUSTOMER FAVORITES ──
async function getCustomerFavorites(customerPhone, businessName) {
    try {
        const { data } = await supabase
            .from('customer_favorites')
            .select('item_name, order_count')
            .eq('customer_phone', customerPhone)
            .eq('business_name', businessName)
            .gte('order_count', 2) // Items ordered 2+ times
            .order('order_count', { ascending: false })
            .limit(3); // Top 3 favorites
        
        return data || [];
    } catch (e) {
        console.log('[favorites] Error fetching:', e.message);
        return [];
    }
}

function isInActiveCheckoutFlow(activeSession, conversationHistory, currentCart) {
    if (activeSession && activeSession.checkout_phase) return true;
    const lastAssistant = [...conversationHistory].reverse().find(h => h.role === 'assistant');
    const lastBotText = lastAssistant ? lastAssistant.content : '';
    if (!lastBotText) return false;

    // Don't block feedback if the last bot message was a rating request
    if (/rating from 1 to 5/i.test(lastBotText) || /give us a rating/i.test(lastBotText) || /rate your (order|experience)/i.test(lastBotText)) return false;
    if (conversationHistory.length > 0 && activeSession?.checkout_phase) return true;

    return (
        (/reply 1 or 2/i.test(lastBotText) && /momo|cash|pay on/i.test(lastBotText)) ||
        assistantAskedForContactPhone(lastBotText) ||
        assistantAskedForDeliveryAddress(lastBotText)
    );
}

async function handleIncomingMessage(req, res) {
    const incomingMsg = req.body.Body ? req.body.Body.trim() : '';
    const fromNumber = req.body.From;
    console.log('Message from ' + fromNumber + ': ' + incomingMsg);
    res.writeHead(200, { 'Content-Type': 'text/xml' });
    res.end('<Response></Response>');
    await processInBackground(incomingMsg, fromNumber);
}

async function processInBackground(incomingMsg, fromNumber) {
    let replyMessage = '';
    let outcome = 'replied';
    let errorMessage = null;
    let sendOk = true;
    try {
        console.log('processInBackground started for ' + fromNumber + ' with message: ' + incomingMsg);
        const msgLower = incomingMsg.toLowerCase().trim();

        const { data: businesses } = await supabase.from('registered_businesses').select('*').order('business_name', { ascending: true });

        const { data: sessionData } = await supabase
            .from('customer_sessions').select('*')
            .eq('customer_phone', fromNumber)
            .order('created_at', { ascending: false })
            .limit(1);

        const activeSession = sessionData && sessionData.length > 0 ? sessionData[0] : null;
        const selectedBusiness = activeSession ? activeSession.business_name : null;
        const customerName = activeSession ? activeSession.customer_name : null;

        const { data: history } = await supabase
            .from('conversation_history').select('*')
            .eq('customer_phone', fromNumber)
            .eq('business_name', selectedBusiness || '')
            .order('created_at', { ascending: true })
            .limit(20); // History cleared after each order

        const conversationHistory = history || [];

        const { data: cartData } = await supabase
            .from('carts').select('*')
            .eq('customer_phone', fromNumber)
            .eq('business_name', selectedBusiness || '')
            .order('updated_at', { ascending: false })
            .limit(1);

        const currentCart = cartData && cartData.length > 0 ? cartData[0].items : [];

        if (!incomingMsg) {
            replyMessage = 'Welcome to DelivaGH! Send "Hi" to get started.';
        } else if (msgLower === 'hi' || msgLower === 'hello' || msgLower === 'start') {
            await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
            await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
            await supabase.from('carts').delete().eq('customer_phone', fromNumber);
            let bizList = 'Welcome to DelivaGH! 🚀\n\nPlease select a business:\n\n';
            businesses.forEach((biz, index) => {
                bizList += (index + 1) + '. ' + biz.business_name + '\n';
                if (biz.description) bizList += '   ' + biz.description + '\n';
                bizList += '\n';
            });
            replyMessage = bizList + 'Reply with the number or name of the business';
        } else if (msgLower === 'back') {
            await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
            await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
            await supabase.from('carts').delete().eq('customer_phone', fromNumber);
            let bizList = 'Please select a business:\n\n';
            businesses.forEach((biz, index) => {
                bizList += (index + 1) + '. ' + biz.business_name + '\n';
                if (biz.description) bizList += '   ' + biz.description + '\n';
                bizList += '\n';
            });
            replyMessage = bizList + 'Reply with the number or name of the business';
        } else if (!selectedBusiness) {
            const bizNames = businesses.map((b, i) => (i + 1) + '. ' + b.business_name).join('\n');
            const response = await groq.chat.completions.create({
                model: 'llama-3.3-70b-versatile',
                max_tokens: 50,
                messages: [
                    { role: 'system', content: 'You help identify which business a customer wants from this list:\n' + bizNames + '\n\nRespond with ONLY the exact business name. If unclear respond with "UNKNOWN".' },
                    { role: 'user', content: incomingMsg }
                ]
            });
            const chosenBiz = response.choices[0].message.content.trim();
            const matchedBiz = businesses.find(b => b.business_name.toLowerCase() === chosenBiz.toLowerCase());

            if (!matchedBiz || chosenBiz === 'UNKNOWN') {
                let bizList = 'Please select a business:\n\n';
                businesses.forEach((biz, index) => {
                    bizList += (index + 1) + '. ' + biz.business_name + '\n';
                    if (biz.description) bizList += '   ' + biz.description + '\n';
                    bizList += '\n';
                });
                replyMessage = bizList + 'Reply with the number or name of the business';
            } else {
                const settings = await getBusinessSettings(matchedBiz.business_name);
                if (!isBusinessOpen(settings)) {
                    const [closeH, closeM] = settings.close_time.split(':');
                    const [openH, openM] = settings.open_time.split(':');
                    replyMessage = matchedBiz.business_name + ' is currently closed 🔒\n\nOpening hours: ' + openH + ':' + openM + ' - ' + closeH + ':' + closeM + '\n\nPlease try again during opening hours!';
                } else {
                    await supabase.from('customer_sessions').insert([{ customer_phone: fromNumber, business_name: matchedBiz.business_name, customer_name: null }]);
                    await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
                    await supabase.from('carts').delete().eq('customer_phone', fromNumber);

                    const { data: prevOrders } = await supabase
                        .from('orders').select('customer_name')
                        .eq('customer_phone', fromNumber)
                        .eq('business_name', matchedBiz.business_name)
                        .not('customer_name', 'is', null)
                        .order('created_at', { ascending: false })
                        .limit(1);

                    if (prevOrders && prevOrders.length > 0 && prevOrders[0].customer_name) {
                        const prevName = prevOrders[0].customer_name;
                        replyMessage = 'You selected ' + matchedBiz.business_name + '! 🎉\n\nWelcome back! Are you still *' + prevName + '*?\n\nReply *Yes* to confirm or send your name if it\'s different.';
                    } else {
                        replyMessage = 'You selected ' + matchedBiz.business_name + '! 🎉\n\nWhat\'s your name? 😊';
                    }
                }
            }
        } else if (!customerName) {
            if (isExplicitMenuKeyword(msgLower)) {
                replyMessage = await buildMenuReplyForBusiness(selectedBusiness);
            } else {
                const { data: prevOrders } = await supabase
                    .from('orders').select('customer_name')
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness)
                    .not('customer_name', 'is', null)
                    .order('created_at', { ascending: false })
                    .limit(1);

                let resolvedName = null;
                if (prevOrders && prevOrders.length > 0 && prevOrders[0].customer_name) {
                    resolvedName = await resolveNameFromReply(incomingMsg, prevOrders[0].customer_name);
                } else {
                    resolvedName = incomingMsg.trim();
                }

                await supabase.from('customer_sessions')
                    .update({ customer_name: resolvedName })
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);

                replyMessage = 'Nice to meet you, *' + resolvedName + '*! 👋\n\nHow can I help you today?\n- Ask to see our MENU\n- Place an order\n- Type BACK to choose a different business';
            }
        } else {
            console.log('Calling getBotReply for ' + fromNumber);
            replyMessage = await getBotReply(incomingMsg, fromNumber) || '';
            console.log('getBotReply completed for ' + fromNumber + ' with reply length: ' + replyMessage.length);
        }

        try {
            console.log('Attempting sendWhatsApp to ' + fromNumber);
            
            // ── SMART BUTTON / LIST DETECTION ──
            let interactiveSent = false;
            
            // Strip emojis from reply for pattern matching only
            const replyForMatch = replyMessage.replace(/[\u{1F000}-\u{1FFFF}]|[\u{2600}-\u{27FF}]/gu, '').trim();

            // Business selection list
            if (/please select a business|welcome to delivagh/i.test(replyForMatch) && /1\./.test(replyForMatch)) {
                const lines = replyMessage.split('\n').filter(l => /^\d+\./.test(l.trim()));
                if (lines.length > 0) {
                    const rows = lines.map((line, i) => {
                        const name = line.replace(/^\d+\.\s*/, '').trim();
                        return { id: 'biz_' + i + '_' + name.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 50), title: name.slice(0, 24), description: '' };
                    });
                    const headerText = 'Welcome to DelivaGH! 🚀';
                    const bodyText = 'Tap below to select a business and start ordering.';
                    interactiveSent = await sendInteractiveList(fromNumber, headerText + '\n\n' + bodyText, 'Select Business', [{ title: 'Available Businesses', rows }]);
                }
            }
            // Pickup or Delivery
            else if (/pickup or delivery/i.test(replyForMatch)) {
                interactiveSent = await sendInteractiveButtons(fromNumber, replyForMatch.replace(/pickup or delivery\??/i, '').trim() + '\n\nHow would you like to receive your order?',
                    [{ id: 'pickup', title: 'Pickup' }, { id: 'delivery', title: 'Delivery' }]);
            }
            // MoMo or Cash payment
            else if (/how would you like to pay|reply 1 or 2/i.test(replyForMatch) && /momo/i.test(replyForMatch)) {
                const cleanBody = replyForMatch.replace(/reply 1 or 2/i, '').replace(/1\.\s*momo/i, '').replace(/2\.\s*cash/i, '').trim();
                interactiveSent = await sendInteractiveButtons(fromNumber, cleanBody || 'How would you like to pay?',
                    [{ id: 'momo', title: 'MoMo' }, { id: 'cash', title: 'Cash' }]);
            }
            // Same number or different
            else if (/reach you on this whatsapp|same.*number.*different|different.*number/i.test(replyForMatch)) {
                interactiveSent = await sendInteractiveButtons(fromNumber, replyForMatch,
                    [{ id: 'same', title: 'Same number' }, { id: 'different', title: 'Different number' }]);
            }
            // Add more or checkout
            else if (/add more or checkout/i.test(replyForMatch)) {
                interactiveSent = await sendInteractiveButtons(fromNumber, replyForMatch.replace(/add more or checkout\??/i, '').trim() || 'What would you like to do?',
                    [{ id: 'checkout', title: 'Checkout' }, { id: 'add more', title: 'Add more' }]);
            }
            // Picture offer
            else if (/would you like to see a picture of/i.test(replyForMatch)) {
                interactiveSent = await sendInteractiveButtons(fromNumber, replyForMatch.replace(/reply yes to see it\.?/i, '').trim(),
                    [{ id: 'yes', title: 'Yes please' }, { id: 'no', title: 'No thanks' }]);
            }
            // Add item to order offer
            else if (/would you like to add .+ to your order/i.test(replyForMatch)) {
                interactiveSent = await sendInteractiveButtons(fromNumber, replyForMatch,
                    [{ id: 'yes', title: 'Yes, add it' }, { id: 'no', title: 'No thanks' }]);
            }

            if (!interactiveSent) {
                await sendWhatsApp(fromNumber, replyMessage);
            }
            console.log('Reply sent to ' + fromNumber);
        } catch (e) {
            sendOk = false;
            errorMessage = e.message || String(e);
            if (e.response?.data) {
                console.log('Send reply API error for ' + fromNumber + ':', JSON.stringify(e.response.data));
            } else {
                console.log('Send reply transport/internal error for ' + fromNumber + ':', e.message);
            }
            if (e.stack) console.log(e.stack);
        }

        if (!replyMessage || !String(replyMessage).trim()) outcome = 'no_reply';
        else if (!sendOk) outcome = 'send_failed';

    } catch (error) {
        outcome = 'error';
        errorMessage = error.message || String(error);
        console.log('Background error for ' + fromNumber + ':', error.message);
        if (error.stack) console.log(error.stack);
    } finally {
        try {
            const business_name = await resolveSessionBusinessName(fromNumber);
            await logWebhookInbound({
                source: 'twilio',
                customer_phone: fromNumber,
                message_id: null,
                body: incomingMsg || '',
                business_name,
                outcome,
                reply_preview: replyMessage && replyMessage.trim() ? replyMessage : null,
                error_message: errorMessage,
                meta_timestamp: null,
            });
        } catch (e) {
            console.warn('[webhook log twilio]', e.message);
        }
    }
}

// Resolve the business name(s) owned by an authenticated vendor (by auth user_id).
// Used to scope /notify and /broadcast to the vendor's own data so vendor A
// cannot act on vendor B's orders/customers.
async function getVendorBusinessNames(userId) {
    if (!userId) return [];
    const { data } = await supabase
        .from('businesses')
        .select('name')
        .eq('user_id', userId);
    return (data || [])
        .map(b => (b.name || '').trim())
        .filter(Boolean);
}

async function notifyCustomer(req, res) {
    const { customerPhone, orderId, status, deliveryType } = req.body;

    // ── AUTHORIZATION ──
    // The order must belong to a business owned by the authenticated vendor.
    // Ownership is derived from the verified token (req.vendorUser), NOT from
    // any business identifier in the request body.
    if (!orderId) return res.status(400).json({ error: 'orderId required' });
    try {
        const ownedNames = await getVendorBusinessNames(req.vendorUser?.id);
        const { data: ownOrder } = await supabase
            .from('orders')
            .select('business_name')
            .eq('id', orderId)
            .maybeSingle();
        if (!ownOrder || !ownedNames.includes((ownOrder.business_name || '').trim())) {
            return res.status(403).json({ error: 'Forbidden' });
        }
    } catch (e) {
        console.log('notifyCustomer authorization error:', e.message);
        return res.status(403).json({ error: 'Forbidden' });
    }
    let message = '';
    console.log('notifyCustomer called:', { customerPhone, orderId, status, deliveryType });

    if (status === 'confirmed') {
        try {
            const { data: order } = await supabase
                .from('orders')
                .select('total_amount, id, payment_method, momo_number, business_name, payment_status')
                .eq('id', orderId)
                .single();
            
            const totalAmount = order?.total_amount || 0;
            const paymentMethod = order?.payment_method || 'cash';
            const businessName = order?.business_name || '';

            // Fetch vendor contact number
            let vendorContact = '';
            try {
                const { data: bizData } = await supabase
                    .from('businesses')
                    .select('contact_number')
                    .eq('name', businessName)
                    .maybeSingle();
                
                if (bizData?.contact_number) {
                    vendorContact = '\n📞 Vendor: ' + String(bizData.contact_number).trim();
                    console.log('[order-confirm] Vendor contact:', bizData.contact_number);
                }
            } catch (e) {
                console.log('[order-confirm] Could not fetch vendor contact:', e.message);
            }

            // ── STEP 1: VENDOR ACCEPTS ORDER ──
            if (paymentMethod === 'cash') {
                // Cash payment flow
                message = 'Your order has been accepted! 🎉\n\nPlease have GHS ' + totalAmount.toFixed(2) + ' ready on ' + (deliveryType === 'pickup' ? 'pickup' : 'delivery') + '. We\'ll keep you updated!' + vendorContact;
            } else if (paymentMethod === 'momo') {
                const { data: orderData } = await supabase
                    .from('orders')
                    .select('momo_number, momo_network, total_amount, delivery_type')
                    .eq('id', orderId)
                    .single();

                const savedMomo = orderData?.momo_number;
                const total = parseFloat(orderData?.total_amount != null ? orderData.total_amount : totalAmount).toFixed(2);
                const momoDisplay = savedMomo ? String(savedMomo).replace(/\D/g, '').slice(-4) : null;

                // Detect network
                const { detectNetwork } = require('../utils/detectNetwork');
                const { generateKoraPaymentLink } = require('../services/koraPayment');
                const { sendInteractiveButtons } = require('../services/whatsappHelpers');

                const detectedNetwork = (orderData?.momo_network || detectNetwork(savedMomo || '')).toLowerCase();
                const deliveryLabel = (orderData?.delivery_type || 'delivery') === 'pickup' ? 'Pay on Pickup' : 'Pay on Delivery';

                // All networks — normal STK prompt flow
                await supabase
                    .from('customer_sessions')
                    .update({
                        phase: 'awaiting_momo_confirm',
                        pending_order_id: orderId
                    })
                    .eq('customer_phone', customerPhone);

                const confirmText = savedMomo && momoDisplay
                    ? `✅ Your order has been confirmed! 🎉\n\nReady to pay *GHS ${total}* via MoMo?\n\nWe'll send a prompt to your number ending in *${momoDisplay}*`
                    : `✅ Your order has been confirmed! 🎉\n\nReady to pay *GHS ${total}* via MoMo?\n\nWe'll send a payment prompt to the MoMo number on your order.`;

                await sendInteractiveButtons(customerPhone, confirmText, [
                    { id: 'momo_pay_confirm_yes', title: 'Yes, send prompt' },
                    { id: 'momo_pay_use_different', title: 'Use different number' }
                ]);

                return res.json({ success: true });
            } else {
                // Fallback for other payment methods
                const { initializePayment } = require('../services/paystack');
                const customerEmail = customerPhone.replace('whatsapp:', '').replace('+', '').replace(/\D/g, '') + '@delivagh.com';
                
                if (totalAmount > 0) {
                    const { data: bizData } = await supabase.from('businesses').select('split_code').eq('name', businessName).single();
                    const splitCode = bizData?.split_code || null;
                    const payment = await initializePayment(customerEmail, totalAmount, orderId, customerPhone, splitCode);
                    if (payment && payment.authorization_url) {
                        message = 'DelivaGH: Your order #' + orderId.substring(0, 8).toUpperCase() + ' has been confirmed! 🎉\n\nPlease pay GHS ' + totalAmount.toFixed(2) + ' here:\n' + payment.authorization_url + vendorContact;
                    } else {
                        message = 'DelivaGH: Your order #' + orderId.substring(0, 8).toUpperCase() + ' has been confirmed! We are now preparing your order.' + vendorContact;
                    }
                } else {
                    message = 'DelivaGH: Your order #' + orderId.substring(0, 8).toUpperCase() + ' has been confirmed! We are now preparing your order.' + vendorContact;
                }
            }
        } catch (e) {
            console.log('Payment gen error:', e.message);
            message = 'DelivaGH: Your order #' + orderId.substring(0, 8).toUpperCase() + ' has been confirmed! We are now preparing your order.';
        }
    } else if (status === 'preparing') {
        message = 'DelivaGH: Your order #' + orderId.substring(0, 8).toUpperCase() + ' is now being prepared! 👨‍🍳 Sit tight, it will be ready soon.';
    } else if (status === 'ready') {
        message = deliveryType === 'pickup'
            ? 'DelivaGH: Your order #' + orderId.substring(0, 8).toUpperCase() + ' is READY for pickup! 🎉 Please come collect your order.'
            : 'DelivaGH: Your order #' + orderId.substring(0, 8).toUpperCase() + ' is on the way! 🛵 Your rider is heading to you now.';
    } else if (status === 'delivered') {
        await supabase.from('orders').update({ delivered_at: new Date().toISOString() }).eq('id', orderId);
        message = deliveryType === 'pickup'
            ? 'DelivaGH: Thank you for picking up order #' + orderId.substring(0, 8).toUpperCase() + '! 😊 We hope you enjoy it.'
            : 'DelivaGH: Your order #' + orderId.substring(0, 8).toUpperCase() + ' has been delivered! 🎉 Enjoy your meal.';
    } else if (status === 'rejected') {
        message = 'DelivaGH: Sorry, your order #' + orderId.substring(0, 8).toUpperCase() + ' could not be accepted at this time. 😔 Please try again or contact the business directly.';
    }

    try {
        await sendWhatsApp(customerPhone, message);
        res.json({ success: true });
    } catch (e) {
        console.log('notifyCustomer sendWhatsApp error:', { status, orderId, deliveryType, customerPhone, error: e?.message || e });
        res.status(500).json({ success: false, error: e?.message || 'sendWhatsApp failed' });
    }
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
                await sendWhatsApp(phone, broadcastMsg);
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

async function handleBaileysMessage(req, res) {
    const incomingMsg = req.body.Body ? req.body.Body.trim() : '';
    const fromNumber = req.body.From;
    try {
        const reply = await getBotReply(incomingMsg, fromNumber);
        res.json({ reply });
    } catch (error) {
        console.log('Baileys handler error:', error.message);
        res.json({ reply: 'Sorry, something went wrong. Please try again.' });
    }
}

async function sendTypingIndicator(toNumber, messageId) {
    try {
        if (!messageId) return;
        await axios.post(
            `https://graph.facebook.com/v21.0/${process.env.META_PHONE_NUMBER_ID}/messages`,
            {
                messaging_product: 'whatsapp',
                status: 'read',
                message_id: messageId,
                typing_indicator: { type: 'text' }
            },
            {
                headers: {
                    Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`,
                    'Content-Type': 'application/json'
                }
            }
        );
        console.log('[read-receipt] Sent for message:', messageId);
    } catch (err) {
        console.error('[read-receipt] Failed:', err.message, err.response?.data ? JSON.stringify(err.response.data) : '');
    }
}

async function handleMetaMessage(fromNumber, incomingMsg, returnReply = false, meta = {}) {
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
        reply = await getBotReply(incomingMsg, fromNumber, { ...meta, flowRegister: meta.flowRegister || meta.type === 'flow_register' });
        console.log('handleMetaMessage getBotReply completed for ' + fromNumber + ' with reply length: ' + (reply ? reply.length : 0));
        if (returnReply) return reply;
        if (!reply || !String(reply).trim()) outcome = 'no_reply';
        if (reply) {
            try {
                await sendWhatsApp(fromNumber, reply);
                console.log('Reply sent successfully to ' + fromNumber);
            } catch (sendError) {
                console.error('Failed to send WhatsApp reply to ' + fromNumber + ':', sendError.message);
                outcome = 'send_failed';
                errorMessage = sendError.message;
                throw sendError;
            }
        }
    } catch (error) {
        console.error('Meta handler error:', error.message, error.stack);
        if (outcome === 'replied' || outcome === 'no_reply') {
            outcome = 'error';
            errorMessage = error.message;
        } else if (!errorMessage) {
            errorMessage = error.message;
        }
        if (returnReply) return 'Sorry, something went wrong. Please try again.';
        try {
            await sendWhatsApp(fromNumber, 'Sorry, something went wrong. Please try again.');
        } catch (fallbackError) {
            console.error('Failed to send error message to ' + fromNumber + ':', fallbackError.message);
            errorMessage = (errorMessage ? errorMessage + '; ' : '') + fallbackError.message;
        }
    } finally {
        if (!returnReply) {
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
}

module.exports = {
    handleIncomingMessage,
    handleBaileysMessage,
    handleMetaMessage,
    dispatchMetaIncomingMessage,
    collectWhatsAppTextMessagesFromPayload,
    notifyCustomer,
    broadcastMessage,
    updateSettings,
    resyncBusinesses,
    sendWhatsApp
};