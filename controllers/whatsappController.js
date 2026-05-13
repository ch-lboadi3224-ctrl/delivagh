const supabase = require('../services/supabase');
const { logWebhookInbound, resolveSessionBusinessName } = require('../services/webhookInboundLog');
const { sendWhatsApp } = require('../services/whatsappSend');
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

// FIX 3 — Message deduplication at module level (persists across requests)
const processedMsgIds = new Map(); // messageId → timestamp

// Cleanup old message IDs every 5 minutes to prevent memory leak
setInterval(() => {
    const cutoff = Date.now() - 60000; // 60 seconds
    let cleaned = 0;
    for (const [id, ts] of processedMsgIds.entries()) {
        if (ts < cutoff) {
            processedMsgIds.delete(id);
            cleaned++;
        }
    }
    if (cleaned > 0) {
        console.log(`[dedup] Cleaned ${cleaned} old message IDs from memory`);
    }
}, 5 * 60 * 1000); // Run every 5 minutes

const metaMessageTail = new Map();
const seenMetaMessageIds = new Set();
const lastProcessedMetaTimestamp = new Map();

function shouldProcessMetaMessageId(messageId) {
    if (!messageId) return true;
    
    // FIX 3 — Check module-level deduplication map
    if (processedMsgIds.has(messageId)) {
        console.log('[dedup] Duplicate message ignored:', messageId);
        return false;
    }
    
    // Mark as processed with current timestamp
    processedMsgIds.set(messageId, Date.now());
    
    // Also keep the old Set for backward compatibility (will be cleaned by interval)
    if (seenMetaMessageIds.has(messageId)) return false;
    seenMetaMessageIds.add(messageId);
    setTimeout(() => seenMetaMessageIds.delete(messageId), 5 * 60 * 1000);
    return true;
}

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

function dispatchMetaIncomingMessage({ fromNumber, incomingMsg, messageId, timestampSec: timestampRaw, type, mediaId }) {
    const metaTs = parseMetaTimestampSec(timestampRaw);
    const orderingSec = metaTs != null ? metaTs : Date.now() / 1000;

    if (metaTs != null && isMetaMessageTooOldForBacklog(metaTs)) {
        console.log('Meta skip backlog message (older than META_MAX_MESSAGE_AGE_SECONDS):', { messageId, metaTs, preview: String(incomingMsg || '').slice(0, 40) });
        logWebhookInbound({ source: 'meta', customer_phone: fromNumber, message_id: messageId || null, body: incomingMsg || '', business_name: null, outcome: 'skipped', skip_reason: 'backlog_too_old', meta_timestamp: new Date(metaTs * 1000).toISOString() }).catch(() => { });
        return Promise.resolve();
    }

    if (shouldSkipOlderThanLastProcessed(fromNumber, orderingSec)) {
        console.log('Meta skip out-of-order message:', { messageId, orderingSec, last: lastProcessedMetaTimestamp.get(fromNumber), preview: String(incomingMsg || '').slice(0, 40) });
        logWebhookInbound({ source: 'meta', customer_phone: fromNumber, message_id: messageId || null, body: incomingMsg || '', business_name: null, outcome: 'skipped', skip_reason: 'out_of_order', meta_timestamp: metaTs != null ? new Date(metaTs * 1000).toISOString() : null }).catch(() => { });
        return Promise.resolve();
    }

    if (!shouldProcessMetaMessageId(messageId)) {
        console.log('Meta skip duplicate message id:', messageId);
        logWebhookInbound({ source: 'meta', customer_phone: fromNumber, message_id: messageId || null, body: incomingMsg || '', business_name: null, outcome: 'skipped', skip_reason: 'duplicate_message_id', meta_timestamp: metaTs != null ? new Date(metaTs * 1000).toISOString() : null }).catch(() => { });
        return Promise.resolve();
    }

    return enqueueMetaMessage(fromNumber, async () => {
        try {
            await handleMetaMessage(fromNumber, incomingMsg, false, { messageId, timestampSec: metaTs, type, mediaId });
        } finally {
            recordProcessedMetaTimestamp(fromNumber, orderingSec);
        }
    });
}

function collectWhatsAppTextMessagesFromPayload(body) {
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

async function getBotReply(rawIncomingMsg, fromNumber, metadata = {}) {
    // ── FEATURE FLAG: LEGACY SHORTCUTS ──
    const USE_LEGACY_SHORTCUTS = process.env.USE_LEGACY_SHORTCUTS === 'true';
    
    try {
        const incomingMsg = sanitizeUserInput(rawIncomingMsg);
        if (!incomingMsg) return 'Welcome to DelivaGH! Send "Hi" to get started.';

        // ── GLOBAL BOT STATUS CHECK (HIGHEST PRIORITY) ──
        try {
            const { data: botSettings } = await supabase
                .from('bot_settings')
                .select('bot_active, offline_message')
                .eq('id', 1)
                .maybeSingle();
            
            if (botSettings && botSettings.bot_active === false) {
                console.log('[bot-status] Bot is globally disabled, sending offline message');
                const offlineMsg = botSettings.offline_message || 'Sorry, we are currently unavailable. Please try again later. 🔴';
                return offlineMsg;
            }
        } catch (e) {
            console.log('[bot-status] Error checking bot status:', e.message);
            // If table doesn't exist or error occurs, continue normally (fail open)
        }

    // ── PRIORITY: RATING REPLY ──
    {
        const { data: earlyHistory } = await supabase
            .from('conversation_history')
            .select('*')
            .eq('customer_phone', fromNumber)
            .order('created_at', { ascending: true })
            .limit(20); // History cleared after each order
        const earlyConvHistory = earlyHistory || [];
        if (earlyConvHistory.length > 0) {
            const { data: earlySession } = await supabase
                .from('customer_sessions')
                .select('business_name')
                .eq('customer_phone', fromNumber)
                .order('created_at', { ascending: false })
                .limit(1);
            const earlyBusiness = earlySession && earlySession.length > 0 ? earlySession[0].business_name : null;
            if (earlyBusiness) {
                const lastAssistantMsg = [...earlyConvHistory].reverse().find(h => h.role === 'assistant')?.content || '';
                if (/rating from 1 to 5/i.test(lastAssistantMsg) && /^[1-5]$/.test(incomingMsg.trim())) {
                    const feedbackReply = await tryProcessFeedbackMessage(incomingMsg, fromNumber, earlyBusiness);
                    if (feedbackReply) return feedbackReply;
                }
            }
        }
    }

    const msgLower = incomingMsg.toLowerCase().trim();

    const { data: businesses } = await supabase
        .from('registered_businesses')
        .select('*')
        .order('business_name', { ascending: true });

    const { data: sessionData } = await supabase
        .from('customer_sessions')
        .select('*')
        .eq('customer_phone', fromNumber)
        .order('created_at', { ascending: false })
        .limit(1);

    let activeSession = sessionData && sessionData.length > 0 ? sessionData[0] : null;
    let selectedBusiness = activeSession ? activeSession.business_name : null;
    let customerName = activeSession ? activeSession.customer_name : null;

    const { data: history } = await supabase
        .from('conversation_history')
        .select('*')
        .eq('customer_phone', fromNumber)
        .eq('business_name', selectedBusiness || '')
        .order('created_at', { ascending: true })
        .limit(20); // History cleared after each order

    const conversationHistory = history || [];

    const { data: cartData } = await supabase
        .from('carts')
        .select('*')
        .eq('customer_phone', fromNumber)
        .eq('business_name', selectedBusiness || '')
        .order('updated_at', { ascending: false })
        .limit(1);

    const currentCart = cartData && cartData.length > 0 ? cartData[0].items : [];

    if (!incomingMsg) return 'Welcome to DelivaGH! Send "Hi" to get started.';

    // ── FEEDBACK: only run when NOT in active checkout flow ──
    if (!isInActiveCheckoutFlow(activeSession, conversationHistory, currentCart)) {
        const feedbackReply = await tryProcessFeedbackMessage(incomingMsg, fromNumber, selectedBusiness);
        if (feedbackReply) return feedbackReply;
    }

    // ── SMART RESET DETECTION ──
    if (msgLower === 'hi' || msgLower === 'hello' || msgLower === 'start') {
        try {
            // Check if customer has recent activity (order placed, active conversation)
            const recentActivityCutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString(); // 5 minutes ago
            
            // Check for recent orders
            const { data: recentOrders } = await supabase
                .from('orders')
                .select('id, created_at')
                .eq('customer_phone', fromNumber)
                .gte('created_at', recentActivityCutoff)
                .limit(1);
            
            // Check for recent conversation
            const recentConversation = conversationHistory.length > 0 && 
                conversationHistory[conversationHistory.length - 1]?.created_at &&
                new Date(conversationHistory[conversationHistory.length - 1].created_at) > new Date(recentActivityCutoff);
            
            // If there's recent activity, treat "hi" as a casual greeting, not a reset
            if ((recentOrders && recentOrders.length > 0) || recentConversation) {
                console.log('[smart-reset] Recent activity detected, treating "hi" as greeting, not reset');
                // Let AI handle it naturally as a greeting
                // Don't reset session - continue to AI processing below
            } else {
                // No recent activity - this is a genuine reset/start
                console.log('[smart-reset] No recent activity, treating "hi" as reset command');
                await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
                await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
                await supabase.from('carts').delete().eq('customer_phone', fromNumber);
                const result = await sendBusinessSelection(fromNumber, businesses, true);
                if (result === '[INTERACTIVE_SENT]') return '';
                return result;
            }
        } catch (resetError) {
            console.error('[smart-reset] Error in reset detection:', resetError.message);
            // Fallback: just reset
            await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
            await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
            await supabase.from('carts').delete().eq('customer_phone', fromNumber);
            const result = await sendBusinessSelection(fromNumber, businesses, true);
            if (result === '[INTERACTIVE_SENT]') return '';
            return result;
        }
    }

    // ── SMART BACK COMMAND ──
    if (msgLower === 'back') {
        // Only allow BACK if customer has an active session (something to go back from)
        if (selectedBusiness) {
            console.log('[smart-back] Customer has active session, allowing BACK to business selection');
            await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
            await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
            await supabase.from('carts').delete().eq('customer_phone', fromNumber);
            const result = await sendBusinessSelection(fromNumber, businesses, false);
            if (result === '[INTERACTIVE_SENT]') return '';
            return result;
        } else {
            // No active session - "back" doesn't make sense, treat as confusion
            console.log('[smart-back] No active session, treating BACK as confusion');
            const result = await sendBusinessSelection(fromNumber, businesses, false);
            if (result === '[INTERACTIVE_SENT]') return '';
            return result;
        }
    }

    // ── SMART BUSINESS CHANGE DETECTION ──
    const businessChangePatterns = [
        /change.*business/i,
        /switch.*business/i,
        /different.*business/i,
        /another.*business/i,
        /select.*different.*business/i,
        /choose.*different.*business/i,
        /want.*different.*business/i,
        /see.*other.*business/i,
        /other.*business/i,
        /show.*me.*the.*business/i,
        /see.*the.*business/i,
        /view.*business/i,
        /list.*business/i,
        /want.*to.*see.*business/i,
        /switch.*vendor/i,
        /change.*vendor/i,
        /different.*vendor/i
    ];
    
    const wantsToChangeBusiness = businessChangePatterns.some(pattern => pattern.test(incomingMsg));
    
    if (wantsToChangeBusiness && selectedBusiness) {
        console.log('[smart-change] Customer wants to change business, showing selection');
        await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
        await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
        await supabase.from('carts').delete().eq('customer_phone', fromNumber);
        const result = await sendBusinessSelection(fromNumber, businesses, false);
        if (result === '[INTERACTIVE_SENT]') return '';
        return result;
    }

    // ── BUSINESS SELECTION ──
    if (!selectedBusiness) {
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
            const result = await sendBusinessSelection(fromNumber, businesses, false);
            if (result === '[INTERACTIVE_SENT]') return '';
            return result;
        }

        const settings = await getBusinessSettings(matchedBiz.business_name);
        if (!isBusinessOpen(settings)) {
            const [closeH, closeM] = settings.close_time.split(':');
            const [openH, openM] = settings.open_time.split(':');
            function fmt(h, m) {
                const hour = parseInt(h);
                const ampm = hour >= 12 ? 'PM' : 'AM';
                const hour12 = hour % 12 === 0 ? 12 : hour % 12;
                return hour12 + ':' + m + ' ' + ampm;
            }
            return matchedBiz.business_name + ' is currently closed 🔒\n\nOpening hours: ' + fmt(openH, openM) + ' - ' + fmt(closeH, closeM) + '\n\nPlease try again during opening hours!';
        }

        const { error: sessionError } = await supabase.from('customer_sessions').insert([{ customer_phone: fromNumber, business_name: matchedBiz.business_name, customer_name: null }]);
        if (sessionError) console.log('Session insert error:', sessionError.message);
        else console.log('Session created for', fromNumber, 'business:', matchedBiz.business_name);
        await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
        await supabase.from('carts').delete().eq('customer_phone', fromNumber);

        const prevName = await getMostRecentCustomerName(fromNumber, matchedBiz.business_name);

        if (prevName) {
            return 'You selected ' + matchedBiz.business_name + '! 🎉\n\nWelcome back! Are you still *' + prevName + '*?\n\nReply *Yes* to confirm or send your name if it\'s different.';
        }
        return 'You selected ' + matchedBiz.business_name + '! 🎉\n\nWhat\'s your name? 😊';
    }

    // ── FIX 2: CHECK FOR EXISTING ACTIVE ORDER (prevent stuck orders) ──
    if (selectedBusiness && customerName) {
        const { data: existingOrders } = await supabase
            .from('orders')
            .select('id, status, payment_status, created_at')
            .eq('customer_phone', fromNumber)
            .eq('business_name', selectedBusiness)
            .order('created_at', { ascending: false })
            .limit(1);
        
        if (existingOrders && existingOrders.length > 0) {
            const order = existingOrders[0];
            const orderAge = Date.now() - new Date(order.created_at).getTime();
            const twoHoursMs = 2 * 60 * 60 * 1000;
            
            // Terminal statuses that should NOT block
            const terminalStatuses = ['delivered', 'rejected', 'cancelled'];
            const failedPayment = order.payment_status === 'failed';
            
            // Case C — Order older than 2 hours
            if (orderAge > twoHoursMs) {
                console.log(`[order-block] Ignoring stale order ${order.id} older than 2hrs`);
                // Don't block - let customer proceed
            }
            // Case B — Terminal status or failed payment
            else if (terminalStatuses.includes(order.status) || failedPayment) {
                console.log(`[order-block] Order ${order.id} is terminal (${order.status}) or failed payment - not blocking`);
                // Don't block - let customer proceed
            }
            // Case A — Active order (pending or confirmed)
            else if (order.status === 'pending' || order.status === 'confirmed') {
                // Check if customer is trying to cancel/start new order
                const cancelPatterns = /new order|cancel|start fresh|start over|start again/i;
                if (cancelPatterns.test(incomingMsg)) {
                    console.log(`[order-block] Customer wants to cancel order ${order.id} and start fresh`);
                    
                    // Cancel the existing order
                    await supabase
                        .from('orders')
                        .update({ status: 'cancelled' })
                        .eq('id', order.id);
                    
                    // Clear session
                    await supabase.from('customer_sessions').delete().eq('customer_phone', fromNumber);
                    await supabase.from('conversation_history').delete().eq('customer_phone', fromNumber);
                    await supabase.from('carts').delete().eq('customer_phone', fromNumber);
                    
                    return "Your previous order has been cancelled. Let's start fresh — type 'menu' to order 🛍️";
                } else {
                    // Block with helpful message
                    console.log(`[order-block] Blocking customer with active order ${order.id}`);
                    return "You have an active order with us! Type 'status' to check it, or 'new order' to cancel it and start fresh.";
                }
            }
        }
    }

    // ── NAME COLLECTION ──
    if (!customerName) {
        if (isExplicitMenuKeyword(msgLower)) return await buildMenuReplyForBusiness(selectedBusiness);

        const prevName = await getMostRecentCustomerName(fromNumber, selectedBusiness);

        let resolvedName = null;
        if (prevName) {
            resolvedName = await resolveNameFromReply(incomingMsg, prevName);
        } else {
            // Use AI to extract name from natural language
            resolvedName = await extractNameFromMessage(incomingMsg);
        }

        await supabase.from('customer_sessions')
            .update({ customer_name: resolvedName })
            .eq('customer_phone', fromNumber)
            .eq('business_name', selectedBusiness);

        // ── CHECK FOR PREVIOUS ORDER (ORDER AGAIN FEATURE) ──
        const { data: lastOrder } = await supabase
            .from('orders')
            .select('id, items, total_amount, created_at')
            .eq('customer_phone', fromNumber)
            .eq('business_name', selectedBusiness)
            .order('created_at', { ascending: false })
            .limit(1);
        
        if (lastOrder && lastOrder.length > 0) {
            const order = lastOrder[0];
            const orderTime = new Date(order.created_at);
            const hoursSinceOrder = (Date.now() - orderTime.getTime()) / (1000 * 60 * 60);
            
            // Only offer "Order Again" if last order was within 30 days
            if (hoursSinceOrder <= 720) { // 30 days = 720 hours
                console.log('[order-again] Found previous order, offering repeat');
                
                // Store last order info in session for quick access
                await supabase
                    .from('customer_sessions')
                    .update({ 
                        last_order_id: order.id,
                        last_order_items: order.items,
                        last_order_total: order.total_amount
                    })
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);
                
                // Re-fetch session to get updated last_order_items
                const { data: updatedSession } = await supabase
                    .from('customer_sessions')
                    .select('*')
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness)
                    .single();
                
                if (updatedSession) {
                    activeSession = updatedSession; // Update in-memory session
                }
                
                return `Nice to meet you, *${resolvedName}*! 👋\n\nWelcome back! Want the same as last time?\n\n${order.items}\nTotal: GHS ${order.total_amount}\n\nReply *YES* to order again or *MENU* to see all items.`;
            }
        }

        return 'Nice to meet you, *' + resolvedName + '*! 👋\n\nHow can I help you today?\n- Ask to see our MENU\n- Place an order\n- Type BACK to choose a different business';
    }

    if (isExplicitMenuKeyword(msgLower)) {
        const menuResult = await buildMenuReplyForBusiness(selectedBusiness, fromNumber);
        if (menuResult === '[INTERACTIVE_LIST_SENT]') {
            // Store in conversation history
            await supabase.from('conversation_history').insert([
                { customer_phone: fromNumber, business_name: selectedBusiness, role: 'user', content: incomingMsg },
                { customer_phone: fromNumber, business_name: selectedBusiness, role: 'assistant', content: '📋 Menu sent [INTERACTIVE_LIST]' }
            ]);
            return ''; // List already sent, don't send text
        }
        return menuResult;
    }
    
    // ── HANDLE "YES" TO ORDER AGAIN ──
    // Match any affirmative response (yes, yeah, yep, yup, sure, ok, etc. with any repetition)
    const msgTrimmed = incomingMsg.toLowerCase().trim();
    
    // Get last bot message to check context
    const { data: lastBotHistory } = await supabase
        .from('conversation_history')
        .select('content')
        .eq('customer_phone', fromNumber)
        .eq('business_name', selectedBusiness)
        .eq('role', 'assistant')
        .order('created_at', { ascending: false })
        .limit(1);
    
    const lastBotMessage = lastBotHistory && lastBotHistory.length > 0 ? lastBotHistory[0].content : '';
    
    // Don't treat "yes" as order-again if:
    // - Message contains context words indicating different intent
    // - Last bot message was asking about a picture
    // - pending_item is set (in item selection flow)
    const isAffirmative = (/^(y+e+s+|y+e+a+h+|y+e+p+|y+u+p+|s+u+r+e+|o+k+a*y*|y+)$/i.test(msgTrimmed)
        && !msgTrimmed.includes('show')
        && !msgTrimmed.includes('photo')
        && !msgTrimmed.includes('picture')
        && !msgTrimmed.includes('see')
        && !(activeSession?.pending_item)
        && !/would you like to see a picture/i.test(lastBotMessage)
        && !/see a picture/i.test(lastBotMessage));
    
    console.log('[order-again-check] msgTrimmed:', msgTrimmed, 'isAffirmative:', isAffirmative, 'has last_order_items:', !!activeSession?.last_order_items);
    
    if (activeSession?.last_order_items && isAffirmative) {
        console.log('[order-again] Customer confirmed repeat order with:', incomingMsg);
        
        // Parse last order items to rebuild cart
        // Format: "1x Water - GHS 1.00, 1x Kelewele - GHS 15.00"
        const itemMatches = activeSession.last_order_items.match(/(\d+)x\s+([^-]+)\s+-\s+GHS\s+([\d.]+)/g);
        
        console.log('[order-again] Parsing last_order_items:', activeSession.last_order_items);
        console.log('[order-again] Found matches:', itemMatches);
        
        if (itemMatches && itemMatches.length > 0) {
            const cartItems = [];
            
            for (const match of itemMatches) {
                const parts = match.match(/(\d+)x\s+([^-]+)\s+-\s+GHS\s+([\d.]+)/);
                if (parts) {
                    const qty = parseInt(parts[1]);
                    const name = parts[2].trim();
                    const totalPrice = parseFloat(parts[3]);
                    const unitPrice = totalPrice / qty;
                    
                    cartItems.push({
                        name: name,
                        price: unitPrice,
                        qty: qty
                    });
                }
            }
            
            if (cartItems.length > 0) {
                // Save cart to database
                await supabase.from('carts').delete().eq('customer_phone', fromNumber).eq('business_name', selectedBusiness);
                await supabase.from('carts').insert(
                    cartItems.map(item => ({
                        customer_phone: fromNumber,
                        business_name: selectedBusiness,
                        item_name: item.name,
                        item_price: item.price,
                        quantity: item.qty
                    }))
                );
                
                // Clear last_order_items from session so this doesn't trigger again
                // Also set a flag to indicate we're in order-again mode
                await supabase
                    .from('customer_sessions')
                    .update({ 
                        last_order_items: null,
                        in_order_again_flow: true 
                    })
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);
                
                console.log('[order-again] Cart rebuilt with', cartItems.length, 'items');
                
                // Go straight to pickup/delivery choice
                const orderSummary = cartItems.map(i => `${i.qty}x ${i.name} - GHS ${(i.price * i.qty).toFixed(2)}`).join('\n');
                const total = cartItems.reduce((sum, i) => sum + (i.price * i.qty), 0).toFixed(2);
                
                // Send buttons for pickup/delivery
                const buttons = [
                    { id: 'pickup', title: 'Pickup' },
                    { id: 'delivery', title: 'Delivery' }
                ];
                
                const summaryText = `Perfect! 🛒\n\nOrder summary:\n${orderSummary}\nTotal: GHS ${total}\n\nPickup or Delivery?`;
                
                try {
                    await sendButtonsToCustomer(fromNumber, summaryText, buttons);
                    return '[INTERACTIVE_SENT]';
                } catch (e) {
                    console.log('[order-again] Button send failed, will send as text');
                    return summaryText;
                }
            }
        }
        
        // If parsing failed, fall through to normal flow
        console.log('[order-again] Failed to parse last order items, falling through to AI');
    }

    // ── HANDLE "DONE" / "CHECKOUT" / "THAT'S ALL" ──
    // Let AI handle checkout naturally - it will see the cart and provide summary
    // No need for rigid detection here

    // ── AI HANDLES THE REST ──
    const { data: menuItems, error: menuError } = await supabase
        .from('menus').select('*')
        .eq('business_name', selectedBusiness)
        .eq('available', true);

    if (menuError) console.log('Menu fetch error:', menuError.message);
    console.log('Menu items fetched for', selectedBusiness, ':', menuItems?.length || 0);

    // Get last bot message for context
    const lastBot = [...conversationHistory].reverse().find(h => h.role === 'assistant')?.content || '';

    // ── PICTURE REQUEST ──
    if (
        /would you like to see a picture/i.test(lastBot) &&
        !/would you like to add/i.test(lastBot) &&
        /^(yes|yeah|yep|sure|ok|okay|show me|send it|yes please|yes,? show me)$/i.test(incomingMsg.trim().toLowerCase())
    ) {
        const itemMatch = lastBot.match(/picture of ([^?]+)\?/i);
        if (itemMatch) {
            const itemName = itemMatch[1].trim();
            console.log('[picture] Looking for item:', itemName);
            // Validate that image_url exists and is not empty
            const matchedItem = (menuItems || []).find(m => 
                m.item_name.toLowerCase() === itemName.toLowerCase() && 
                m.image_url && 
                String(m.image_url).trim().length > 0
            );
            if (matchedItem) {
                console.log('[picture] Found item with image:', matchedItem.item_name, 'URL:', matchedItem.image_url);
                const phoneToken = process.env.META_PHONE_NUMBER_ID;
                const accessToken = process.env.META_ACCESS_TOKEN;
                const recipient = fromNumber.replace(/^whatsapp:/i, '').replace(/\D/g, '');
                try {
                    const response = await fetch(`https://graph.facebook.com/v19.0/${phoneToken}/messages`, {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            messaging_product: 'whatsapp',
                            to: recipient,
                            type: 'image',
                            image: { link: matchedItem.image_url, caption: matchedItem.item_name + ' — GHS ' + parseFloat(matchedItem.item_price).toFixed(2) }
                        })
                    });
                    const data = await response.json();
                    if (!response.ok) {
                        console.error('[picture] Meta error:', JSON.stringify(data));
                    } else {
                        console.log('[picture] Image sent successfully');
                    }
                } catch (e) { 
                    console.error('[picture] Send error:', e.message); 
                }
                return 'Here you go! 📸 Would you like to add ' + matchedItem.item_name + ' to your order?';
            } else {
                console.log('[picture] Item not found or no valid image URL');
                // If bot offered picture but item doesn't have one, apologize and continue
                const fallbackMsg = 'Sorry, looks like we don\'t have a picture for that item yet. Would you like to add ' + itemName + ' to your order anyway?';
                // Store in conversation history to prevent duplicate
                await supabase.from('conversation_history').insert([
                    { customer_phone: fromNumber, business_name: selectedBusiness, role: 'user', content: incomingMsg },
                    { customer_phone: fromNumber, business_name: selectedBusiness, role: 'assistant', content: fallbackMsg }
                ]);
                return fallbackMsg;
            }
        } else {
            console.log('[picture] Could not extract item name from bot message');
        }
    }

    const normalizedInput = normalizeTypos(incomingMsg);
    let phaseHint = null;
    let messageForAi = normalizedInput;
    let addressOverride = null;

    const lastAssistant = [...conversationHistory].reverse().find(h => h.role === 'assistant');
    const lastBotText = lastAssistant ? lastAssistant.content : '';
    const sessionPhase = activeSession && activeSession.checkout_phase;

    const inferredContact = !sessionPhase && lastBotText && assistantAskedForContactPhone(lastBotText);
    const inferredAddress = !sessionPhase && lastBotText && assistantAskedForDeliveryAddress(lastBotText);
    const inferredPayment = !sessionPhase && lastBotText && /reply 1 or 2/i.test(lastBotText) && /momo|cash|pay on/i.test(lastBotText);

    // ── STEP 1: OTP SUBMISSION ──
    if (sessionPhase === 'awaiting_otp') {
        const otp = incomingMsg.trim();
        const reference = activeSession?.paystack_reference;
        const pendingOrderId = activeSession?.pending_order_id;
        
        if (!reference) {
            console.error('[momo-flow] No paystack_reference in session for OTP');
            return 'Sorry, something went wrong. Please try again or contact support.';
        }
        
        console.log('[momo-flow] Customer sent OTP:', otp, 'for reference:', reference);
        
        try {
            const otpResponse = await fetch('https://api.paystack.co/charge/submit_otp', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ otp, reference })
            });
            
            const otpData = await otpResponse.json();
            console.log('[momo-flow] OTP submission response:', otpData);
            
            if (otpData.data?.status === 'success') {
                console.log('[momo-flow] OTP verified, payment successful');
                
                // Clear OTP phase
                await supabase
                    .from('customer_sessions')
                    .update({ 
                        checkout_phase: null, 
                        paystack_reference: null,
                        pending_order_id: null,
                        momo_number: null,
                        momo_network: null
                    })
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);
                
                // Update order status to confirmed
                if (pendingOrderId) {
                    await supabase
                        .from('orders')
                        .update({ 
                            payment_status: 'paid',
                            status: 'confirmed'
                        })
                        .eq('id', pendingOrderId);
                    
                    console.log('[momo-flow] Updated order payment_status to paid and status to confirmed');
                }
                
                return "Payment confirmed ✅ Your vendor has been notified!";
            } else if (otpData.data?.status === 'pay_offline') {
                console.log('[momo-flow] Waiting for PIN entry on phone - polling for completion...');
                
                // Poll payment status up to 30 seconds (10 attempts, 3 seconds apart)
                let paymentSucceeded = false;
                const maxAttempts = 10;
                
                for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                    console.log(`[momo-flow] Polling attempt ${attempt}/${maxAttempts}...`);
                    
                    // Wait 3 seconds between checks
                    await new Promise(resolve => setTimeout(resolve, 3000));
                    
                    // Check payment status
                    const verifyResponse = await fetch(`https://api.paystack.co/transaction/verify/${reference}`, {
                        method: 'GET',
                        headers: {
                            'Authorization': `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
                            'Content-Type': 'application/json'
                        }
                    });
                    
                    const verifyData = await verifyResponse.json();
                    console.log(`[momo-flow] Poll ${attempt} response:`, verifyData.data?.status);
                    
                    if (verifyData.data?.status === 'success') {
                        console.log('[momo-flow] Payment successful after PIN entry');
                        paymentSucceeded = true;
                        
                        // Clear OTP phase
                        await supabase
                            .from('customer_sessions')
                            .update({ 
                                checkout_phase: null, 
                                paystack_reference: null,
                                pending_order_id: null,
                                momo_number: null,
                                momo_network: null
                            })
                            .eq('customer_phone', fromNumber)
                            .eq('business_name', selectedBusiness);
                        
                        // Update order status to confirmed
                        if (pendingOrderId) {
                            await supabase
                                .from('orders')
                                .update({ 
                                    payment_status: 'paid',
                                    order_status: 'confirmed'
                                })
                                .eq('id', pendingOrderId);
                        }
                        
                        return "Payment confirmed ✅ Your vendor has been notified!";
                    }
                }
                
                // If we get here, payment didn't complete within 30 seconds
                if (!paymentSucceeded) {
                    console.log('[momo-flow] Payment not completed after 30 seconds of polling');
                    // Keep session in awaiting_otp state so customer can retry
                    return "We're still waiting for your payment confirmation. Please make sure you entered your MoMo PIN on your phone 📱\n\nIf you've completed the payment, please wait a moment. Otherwise, you can start a new order.";
                }
            } else if (otpData.data?.status === 'send_otp') {
                console.log('[momo-flow] Invalid OTP, asking to retry');
                return "Invalid OTP. Please check and try again 🔐";
            } else {
                console.error('[momo-flow] OTP submission failed:', otpData);
                
                // Clear OTP phase on failure
                await supabase
                    .from('customer_sessions')
                    .update({ 
                        checkout_phase: null, 
                        paystack_reference: null
                    })
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);
                
                return "Payment could not be completed. Please try again or choose Pay on Delivery.";
            }
        } catch (e) {
            console.error('[momo-flow] OTP submission error:', e.message);
            return 'Sorry, something went wrong with the payment. Please try again or contact support.';
        }
    }

    // ── STEP 1B: PAYMENT METHOD CHOICE (for AirtelTigo alternatives) ──
    if (sessionPhase === 'awaiting_payment_method_choice') {
        const choice = incomingMsg.trim();
        const pendingOrderId = activeSession?.pending_order_id;
        
        if (!pendingOrderId) {
            console.error('[payment-choice] No pending order ID found');
            return 'Sorry, something went wrong. Please start a new order.';
        }
        
        // Fetch order details
        const { data: order } = await supabase
            .from('orders')
            .select('*')
            .eq('id', pendingOrderId)
            .single();
        
        if (!order) {
            console.error('[payment-choice] Order not found:', pendingOrderId);
            return 'Sorry, order not found. Please start a new order.';
        }
        
        // Check if vendor has MoMo number set
        const { data: bizData } = await supabase
            .from('businesses')
            .select('momo_number, name')
            .eq('name', order.business_name)
            .maybeSingle();
        
        const vendorMomoNumber = bizData?.momo_number;
        const hasMomoNumber = vendorMomoNumber && vendorMomoNumber.trim() !== '';
        
        if (choice === '1' || choice === '2') {
            // Cash on Delivery or Cash on Pickup
            const paymentMethod = 'cash';
            const deliveryMethod = choice === '1' ? 'delivery' : 'pickup';
            
            console.log(`[payment-choice] Customer chose cash on ${deliveryMethod}`);
            
            // Update order
            await supabase
                .from('orders')
                .update({
                    payment_method: paymentMethod,
                    payment_status: 'pending'
                })
                .eq('id', pendingOrderId);
            
            // Clear checkout phase
            await supabase
                .from('customer_sessions')
                .update({ checkout_phase: null, pending_order_id: null })
                .eq('customer_phone', fromNumber)
                .eq('business_name', selectedBusiness);
            
            const shortId = pendingOrderId.substring(0, 8).toUpperCase();
            return `✅ Order confirmed!\n\nPayment method: Cash on ${deliveryMethod === 'delivery' ? 'Delivery' : 'Pickup'}\nAmount to pay: GHS ${order.total_amount.toFixed(2)}\n\nOrder #${shortId}\n\nPay when you ${deliveryMethod === 'delivery' ? 'receive' : 'collect'} your order. 💰`;
            
        } else if (choice === '3') {
            // Manual MoMo payment - only if vendor has MoMo number
            if (!hasMomoNumber) {
                return 'Sorry, this option is not available. Please choose option 1 or 2.';
            }
            
            console.log('[payment-choice] Customer chose manual MoMo');
            
            // Update order
            await supabase
                .from('orders')
                .update({
                    payment_method: 'manual_momo',
                    payment_status: 'pending'
                })
                .eq('id', pendingOrderId);
            
            // Set phase to await screenshot
            await supabase
                .from('customer_sessions')
                .update({ 
                    checkout_phase: 'awaiting_payment_screenshot',
                    pending_order_id: pendingOrderId
                })
                .eq('customer_phone', fromNumber)
                .eq('business_name', selectedBusiness);
            
            return `Please send GHS ${order.total_amount.toFixed(2)} to:\n📱 ${vendorMomoNumber} (${order.business_name})\n\nAfter payment, send a screenshot of the transaction here.\n\nThe vendor will verify and confirm your order. ✅`;
            
        } else {
            // Invalid choice
            if (hasMomoNumber) {
                return 'Please reply with 1, 2, or 3 to choose your payment method.';
            } else {
                return 'Please reply with 1 or 2 to choose your payment method.';
            }
        }
    }

    // ── STEP 1C: PAYMENT SCREENSHOT UPLOAD (for manual MoMo) ──
    if (sessionPhase === 'awaiting_payment_screenshot') {
        const pendingOrderId = activeSession?.pending_order_id;
        const messageType = metadata?.type;
        const mediaId = metadata?.mediaId;
        
        console.log('[screenshot] Received message, type:', messageType, 'mediaId:', mediaId);
        
        if (messageType !== 'image' || !mediaId) {
            return 'Please send a screenshot of your payment transaction. 📸';
        }
        
        if (!pendingOrderId) {
            console.error('[screenshot] No pending order ID found');
            return 'Sorry, something went wrong. Please contact the vendor directly.';
        }
        
        try {
            console.log('[screenshot] Processing image for order:', pendingOrderId);
            
            // Download image from WhatsApp
            const mediaResponse = await fetch(
                `https://graph.facebook.com/v18.0/${mediaId}`,
                {
                    headers: {
                        'Authorization': `Bearer ${process.env.META_ACCESS_TOKEN}`
                    }
                }
            );
            
            if (!mediaResponse.ok) {
                throw new Error('Failed to fetch media URL');
            }
            
            const mediaData = await mediaResponse.json();
            const mediaUrl = mediaData.url;
            
            console.log('[screenshot] Media URL obtained, downloading file...');
            
            // Download actual file
            const fileResponse = await fetch(mediaUrl, {
                headers: {
                    'Authorization': `Bearer ${process.env.META_ACCESS_TOKEN}`
                }
            });
            
            if (!fileResponse.ok) {
                throw new Error('Failed to download media file');
            }
            
            const fileBuffer = await fileResponse.arrayBuffer();
            const fileName = `${pendingOrderId}.jpg`;
            
            console.log('[screenshot] File downloaded, uploading to Supabase Storage...');
            
            // Upload to Supabase Storage
            const { data: uploadData, error: uploadError } = await supabase.storage
                .from('payment-screenshots')
                .upload(fileName, fileBuffer, {
                    contentType: 'image/jpeg',
                    upsert: true
                });
            
            if (uploadError) {
                console.error('[screenshot] Upload error:', uploadError);
                throw new Error('Failed to upload screenshot');
            }
            
            // Get public URL
            const { data: { publicUrl } } = supabase.storage
                .from('payment-screenshots')
                .getPublicUrl(fileName);
            
            console.log('[screenshot] Screenshot uploaded successfully:', publicUrl);
            
            // Update order with screenshot URL
            await supabase
                .from('orders')
                .update({ payment_screenshot_url: publicUrl })
                .eq('id', pendingOrderId);
            
            // Clear checkout phase
            await supabase
                .from('customer_sessions')
                .update({ checkout_phase: null, pending_order_id: null })
                .eq('customer_phone', fromNumber)
                .eq('business_name', selectedBusiness);
            
            return '📸 Screenshot received!\n\nThe vendor will verify your payment and confirm your order shortly.\n\nThank you! 😊';
            
        } catch (error) {
            console.error('[screenshot] Error processing screenshot:', error.message);
            return 'Sorry, we couldn\'t process your screenshot. Please try again or contact the vendor directly.';
        }
    }

    // MOMO_FLOW_LEGACY: removed - STK now fires from /whatsapp/notify and auto-accept flow
    // See utils/koraHelper.js triggerKoraIfMomo()
    // ── STEP 2: MOMO NUMBER COLLECTION ──
    // if (sessionPhase === 'awaiting_momo_number') {
    //     // FIX 4 — Check if momo_number already collected during checkout
    //     const pendingOrderId = activeSession?.pending_order_id;
    //     if (pendingOrderId) {
    //         const { data: order } = await supabase
    //             .from('orders')
    //             .select('momo_number, total_amount, business_name')
    //             .eq('id', pendingOrderId)
    //             .single();
    //         
    //         if (order && order.momo_number && order.momo_number.trim() !== '') {
    //             console.log(`[momo-flow] Using pre-collected momo_number: ${order.momo_number}`);
    //             
    //             // Skip collection, proceed directly to charge
    //             const { detectMomoNetwork } = require('../services/paystack');
    //             const network = detectMomoNetwork(order.momo_number);
    //             
    //             if (network) {
    //                 // Store in session and proceed
    //                 await supabase
    //                     .from('customer_sessions')
    //                     .update({ 
    //                         checkout_phase: 'processing_momo_payment',
    //                         momo_number: order.momo_number,
    //                         momo_network: network
    //                     })
    //                     .eq('customer_phone', fromNumber)
    //                     .eq('business_name', selectedBusiness);
    //                 
    //                 // Initiate charge (code continues below)
    //                 const momoNumber = order.momo_number;
    //                 // Fall through to charge initiation
    //             } else {
    //                 console.log('[momo-flow] Could not detect network for pre-collected number');
    //                 // Ask for number again
    //             }
    //         }
    //     }
    //     
    //     const { detectMomoNetwork } = require('../services/paystack');
    //     const momoNumber = incomingMsg.trim();
    //     const network = detectMomoNetwork(momoNumber);
    //     
    //     console.log('[momo-flow] Customer sent MoMo number:', momoNumber, 'detected network:', network);
    //     
    //     if (network) {
    //         // Network detected, proceed to charge
    //         const pendingOrderId = activeSession?.pending_order_id;
    //         if (!pendingOrderId) {
    //             console.error('[momo-flow] No pending_order_id in session');
    //             return 'Sorry, I couldn\'t find your pending order. Please contact support.';
    //         }
    //         
    //         // Store MoMo number and network in session
    //         await supabase
    //             .from('customer_sessions')
    //             .update({ 
    //                 checkout_phase: 'processing_momo_payment',
    //                 momo_number: momoNumber,
    //                 momo_network: network
    //             })
    //             .eq('customer_phone', fromNumber)
    //             .eq('business_name', selectedBusiness);
    //         
    //         // Initiate charge
    //         try {
    //             const { data: order } = await supabase
    //                 .from('orders')
    //                 .select('total_amount, business_name')
    //                 .eq('id', pendingOrderId)
    //                 .single();
    //             
    //             if (!order) {
    //                 console.error('[momo-flow] Order not found:', pendingOrderId);
    //                 return 'Sorry, I couldn\'t find your order. Please contact support.';
    //             }
    //             
    //         // MOMO_FLOW_LEGACY: Fetch vendor split code (graceful fallback if missing)
    //         // let splitCode = null;
    //         // try {
    //         //     console.log('[momo-flow] Fetching split_code for business:', order.business_name);
    //         //             
    //         //     const { data: bizData, error: bizError} = await supabase
    //         //         .from('businesses')
    //         //         .select('split_code, name')
    //         //         .eq('name', order.business_name)
    //         //         .maybeSingle();
    //         //     
    //         //     if (bizError) {
    //         //         console.log('[momo-flow] Error fetching business:', bizError.message);
    //         //     }
    //         //     
    //         //     console.log('[momo-flow] Business data:', JSON.stringify(bizData));
    //         //     
    //         //     splitCode = bizData?.split_code || null;
    //         //     console.log('[momo-flow] Vendor split_code:', splitCode || 'none (will use main account)');
    //         //     
    //         //     if (!splitCode) {
    //         //         console.log('[momo-flow] WARNING: No split_code found for business:', order.business_name);
    //         //         console.log('[momo-flow] Check admin dashboard to ensure split_code is saved');
    //         //     }
    //         // } catch (subErr) {
    //         //     console.log('[momo-flow] Could not fetch split_code (will use main account):', subErr.message);
    //         // }
    //         // 
    //         // // ── PAYMENT ROUTING: MTN uses STK push, AirtelTigo uses alternatives, others use payment link ──
    //         // const { routePayment } = require('../utils/paymentRouter');
    //         // const paymentRoute = await routePayment(
    //         //     fromNumber,
    //         //     momoNumber,
    //         //     order.total_amount,
    //         //     pendingOrderId,
    //         //     order.business_name
    //         // );
    //         // 
    //         // if (paymentRoute.method === 'alternatives') {
    //         //     // AirtelTigo - offer alternative payment methods
    //         //     console.log('[payment-alternatives] Offering alternatives for AirtelTigo');
    //         //     
    //         //     // Fetch vendor's MoMo number
    //         //     const { data: bizData } = await supabase
    //         //         .from('businesses')
    //         //         .select('momo_number, name')
    //         //         .eq('name', order.business_name)
    //         //         .maybeSingle();
    //         //     
    //         //     const vendorMomoNumber = bizData?.momo_number || 'Not set';
    //         //     
    //         //     // Set checkout phase to await payment method choice
    //         //     await supabase
    //         //         .from('customer_sessions')
    //         //         .update({ 
    //         //             checkout_phase: 'awaiting_payment_method_choice',
    //         //             pending_order_id: pendingOrderId
    //         //         })
    //         //         .eq('customer_phone', fromNumber)
    //         //         .eq('business_name', selectedBusiness);
    //         //     
    //         //     // Send alternatives message
    //         //     let alternativesMsg = `✅ Order accepted by ${order.business_name}!\n\n⚠️ Please choose a payment method:\n\n`;
    //         //     alternativesMsg += `1️⃣ Cash on Delivery\n`;
    //         //     alternativesMsg += `2️⃣ Cash on Pickup\n`;
    //         //     
    //         //     if (vendorMomoNumber && vendorMomoNumber !== 'Not set') {
    //         //         alternativesMsg += `3️⃣ MoMo to: ${vendorMomoNumber}\n   (Send screenshot after payment)\n\n`;
    //         //         alternativesMsg += `Reply 1, 2, or 3`;
    //         //     } else {
    //         //         alternativesMsg += `\nReply 1 or 2`;
    //         //     }
    //         //     
    //         //     return alternativesMsg;
    //         // }
    //         // 
    //         // // Kora STK push for MTN and Telecel
    //         // if (paymentRoute.method === 'kora_stk') {
    //         //     console.log('[kora] STK push initiated for', paymentRoute.network, '| ref:', paymentRoute.transaction_reference);
    //         //     
    //         //     // Update order with Kora reference
    //         //     await supabase
    //         //         .from('orders')
    //         //         .update({
    //         //             payment_status: 'pending',
    //         //             kora_reference: paymentRoute.transaction_reference
    //         //         })
    //         //         .eq('id', pendingOrderId);
    //         //     
    //         //     // Clear checkout phase
    //         //     await supabase
    //         //         .from('customer_sessions')
    //         //         .update({ 
    //         //             checkout_phase: null, 
    //         //             pending_order_id: null,
    //         //             momo_number: null,
    //         //             momo_network: null
    //         //         })
    //         //         .eq('customer_phone', fromNumber)
    //         //         .eq('business_name', selectedBusiness);
    //         //     
    //         //     // Extract last 4 digits of momo number for display
    //         //     const momoDisplay = (momoNumber || '').slice(-4);
    //         //     await sendWhatsApp(
    //         //         fromNumber,
    //         //         `💳 A payment prompt has been sent to your MoMo number ending in ${momoDisplay}.\n\n` +
    //         //         `Please check your phone and enter your PIN to complete payment. 🙏\n\n` +
    //         //         `Your order is confirmed and will be prepared once payment is received.`
    //         //     );
    //         //     
    //         //     return ''; // Message already sent
    //         // }
    //         // 
    //         // // FIX 5 — Handle Kora minimum amount error
    //         // if (paymentRoute.method === 'kora_minimum_error') {
    //         //     console.log('[kora] Order below GHS 10 minimum, switching to cash payment');
    //         //     
    //         //     // Update order to cash payment
    //         //     await supabase
    //         //         .from('orders')
    //         //         .update({
    //         //             payment_method: 'cash',
    //         //             payment_status: 'pending'
    //         //         })
    //         //         .eq('id', pendingOrderId);
    //         //     
    //         //     // Clear checkout phase
    //         //     await supabase
    //         //         .from('customer_sessions')
    //         //         .update({ 
    //         //             checkout_phase: null, 
    //         //             pending_order_id: null,
    //         //             momo_number: null,
    //         //             momo_network: null
    //         //         })
    //         //         .eq('customer_phone', fromNumber)
    //         //         .eq('business_name', selectedBusiness);
    //         //     
    //         //     return `Your order total is under GHS 10 which is below the minimum for MoMo payments. Please pay cash on pickup/delivery instead. Your order is confirmed! 🎉`;
    //         // }
    //         // 
    //         // // FIX 7 — Handle Kora timeout error
    //         // if (paymentRoute.method === 'kora_timeout_error') {
    //         //     console.log('[kora] Payment request timed out');
    //         //     
    //         //     // Update order to cash payment as fallback
    //         //     await supabase
    //         //         .from('orders')
    //         //         .update({
    //         //             payment_method: 'cash',
    //         //             payment_status: 'pending'
    //         //         })
    //         //         .eq('id', pendingOrderId);
    //         //     
    //         //     // Clear checkout phase
    //         //     await supabase
    //         //         .from('customer_sessions')
    //         //         .update({ 
    //         //             checkout_phase: null, 
    //         //             pending_order_id: null,
    //         //             momo_number: null,
    //         //             momo_network: null
    //         //         })
    //         //         .eq('customer_phone', fromNumber)
    //         //         .eq('business_name', selectedBusiness);
    //         //     
    //         //     return `The payment request is taking longer than expected. Please try again in a moment, or pay cash on pickup/delivery. Your order is confirmed either way! 🎉`;
    //         // }
    //         // 
    //         // // Handle generic Kora errors
    //         // if (paymentRoute.method === 'kora_error') {
    //         //     console.error('[kora] Payment error:', paymentRoute.error);
    //         //     
    //         //     // Update order to cash payment as fallback
    //         //     await supabase
    //         //         .from('orders')
    //         //         .update({
    //         //             payment_method: 'cash',
    //         //             payment_status: 'pending'
    //         //         })
    //         //         .eq('id', pendingOrderId);
    //         //     
    //         //     // Clear checkout phase
    //         //     await supabase
    //         //         .from('customer_sessions')
    //         //         .update({ 
    //         //             checkout_phase: null, 
    //         //             pending_order_id: null,
    //         //             momo_number: null,
    //         //             momo_network: null
    //         //         })
    //         //         .eq('customer_phone', fromNumber)
    //         //         .eq('business_name', selectedBusiness);
    //         //     
    //         //     return `Sorry, we couldn't process your MoMo payment. Please pay cash on pickup/delivery instead. Your order is confirmed! 🎉`;
    //         // }
    //         // 
    //         // // FALLBACK: If we reach here, something went wrong
    //         // console.error('[payment] Unexpected payment method:', paymentRoute.method);
    //         // return 'Sorry, something went wrong with payment routing. Please try again or contact the vendor directly.';
    //         // 
                // PAYSTACK_DISABLED: Old Paystack charge handling
                /*
                if (chargeResult && chargeResult.status === true) {
                    console.log('[momo-flow] Charge successful, checking status:', chargeResult.data?.status);
                    console.log('[momo-flow] Charge successful, checking status:', chargeResult.data?.status);
                    console.log('[momo-flow] Charge response:', JSON.stringify(chargeResult, null, 2));
                    
                    // Check if OTP or PIN is required
                    if (chargeResult.data?.status === 'send_otp' || chargeResult.data?.status === 'pay_offline') {
                        console.log('[momo-flow] OTP/PIN required for payment, status:', chargeResult.data?.status);
                        
                        const reference = chargeResult.data.reference;
                        
                        // Store reference and set OTP phase
                        await supabase
                            .from('customer_sessions')
                            .update({ 
                                checkout_phase: 'awaiting_otp',
                                paystack_reference: reference,
                                pending_order_id: pendingOrderId
                            })
                            .eq('customer_phone', fromNumber)
                            .eq('business_name', selectedBusiness);
                        
                        // Update order with paystack reference
                        if (reference) {
                            await supabase
                                .from('orders')
                                .update({ paystack_reference: reference })
                                .eq('id', pendingOrderId);
                        }
                        
                        // For pay_offline, start background polling immediately
                        if (chargeResult.data?.status === 'pay_offline') {
                            console.log('[momo-flow] Starting background polling for pay_offline');
                            
                            // Start polling in background (don't await - let it run async)
                            (async () => {
                                let paymentSucceeded = false;
                                const maxAttempts = 10;
                                
                                for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                                    console.log(`[momo-flow] Background poll ${attempt}/${maxAttempts}...`);
                                    
                                    // Wait 3 seconds between checks
                                    await new Promise(resolve => setTimeout(resolve, 3000));
                                    
                                    // Check payment status
                                    try {
                                        const verifyResponse = await fetch(`https://api.paystack.co/transaction/verify/${reference}`, {
                                            method: 'GET',
                                            headers: {
                                                'Authorization': `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
                                                'Content-Type': 'application/json'
                                            }
                                        });
                                        
                                        const verifyData = await verifyResponse.json();
                                        console.log(`[momo-flow] Background poll ${attempt} response:`, verifyData.data?.status);
                                        
                                        if (verifyData.data?.status === 'success') {
                                            console.log('[momo-flow] Payment successful! Sending confirmation...');
                                            paymentSucceeded = true;
                                            
                                            // Clear OTP phase
                                            await supabase
                                                .from('customer_sessions')
                                                .update({ 
                                                    checkout_phase: null, 
                                                    paystack_reference: null,
                                                    pending_order_id: null,
                                                    momo_number: null,
                                                    momo_network: null
                                                })
                                                .eq('customer_phone', fromNumber)
                                                .eq('business_name', selectedBusiness);
                                            
                                            // Update order status to paid
                                            await supabase
                                                .from('orders')
                                                .update({ 
                                                    payment_status: 'paid',
                                                    status: 'confirmed'
                                                })
                                                .eq('id', pendingOrderId);
                                            
                                            console.log('[momo-flow] Updated order payment_status to paid and status to confirmed');
                                            
                                            // Send confirmation message to customer
                                            await sendWhatsApp(fromNumber, "Payment confirmed ✅ Your vendor has been notified!");
                                            
                                            break;
                                        }
                                    } catch (e) {
                                        console.error('[momo-flow] Background poll error:', e.message);
                                    }
                                }
                                
                                if (!paymentSucceeded) {
                                    console.log('[momo-flow] Payment not completed after 30 seconds of background polling');
                                }
                            })();
                            
                            return "We've sent a payment prompt to your phone. Enter your MoMo PIN to confirm payment 🔐. This may take a moment.";
                        } else {
                            return "We've sent an OTP to your phone. Please reply with the code to complete payment 🔐";
                        }
                    }
                    
                    // Charge initiated successfully (no OTP needed)
                    console.log('[momo-flow] Charge initiated successfully');
                    
                    // Update order with paystack reference
                    if (chargeResult.data?.reference) {
                        await supabase
                            .from('orders')
                            .update({ paystack_reference: chargeResult.data.reference })
                            .eq('id', pendingOrderId);
                    }
                    
                    // Clear session state
                    await supabase
                        .from('customer_sessions')
                        .update({ 
                            checkout_phase: null,
                            pending_order_id: null,
                            momo_number: null,
                            momo_network: null
                        })
                        .eq('customer_phone', fromNumber)
                        .eq('business_name', selectedBusiness);
                    
                    return 'We\'ve sent a payment prompt to ' + momoNumber + '. Enter your MoMo PIN to confirm payment 🔐. This may take a moment.';
                } else {
                    console.error('[momo-flow] Charge failed:', JSON.stringify(chargeResult, null, 2));
                    
                    // Check for specific error messages
                    const errorMsg = chargeResult?.message || chargeResult?.data?.message || 'Unknown error';
                    console.error('[momo-flow] Error message:', errorMsg);
                    
                    // Check if it's a network/provider issue
                    if (errorMsg.toLowerCase().includes('provider') || errorMsg.toLowerCase().includes('network')) {
                        return `Sorry, there was an issue with ${network === 'tgo' ? 'Telecel' : network === 'mtn' ? 'MTN' : 'your network provider'}. Please try again or use a different number.`;
                    }
                    
                    return 'Sorry, we couldn\'t process your payment. Please try again or contact your vendor directly.';
                }
                */
            // MOMO_FLOW_LEGACY: catch block for commented-out Paystack charge
            // } catch (e) {
            //     console.error('[momo-flow] Charge error:', e.message);
            //     return 'Sorry, something went wrong with the payment. Please try again or contact your vendor directly.';
            // }
        // MOMO_FLOW_LEGACY: else block for network detection (orphaned after commenting out if block)
        // } else {
        //     // Network not detected, ask for confirmation
        //     console.log('[momo-flow] Network not detected, asking for confirmation');
        //     
        //     await supabase
        //         .from('customer_sessions')
        //         .update({ 
        //             checkout_phase: 'awaiting_momo_network',
        //             momo_number: momoNumber
        //         })
        //         .eq('customer_phone', fromNumber)
        //         .eq('business_name', selectedBusiness);
        //     
        //     const buttonsSent = await sendInteractiveButtons(
        //         fromNumber,
        //         'Sorry, we couldn\'t detect your network. Please confirm — are you on MTN, Telecel, or AirtelTigo?',
        //         [
        //             { id: 'mtn', title: 'MTN' },
        //             { id: 'tgo', title: 'Telecel' },
        //             { id: 'att', title: 'AirtelTigo' }
        //         ]
        //     );
        //     
        //     if (buttonsSent) return '';
        //     return 'Sorry, we couldn\'t detect your network. Please reply with:\n1. MTN\n2. Telecel\n3. AirtelTigo';
        // }
    // } // MOMO_FLOW_LEGACY: closing brace for 'if (sessionPhase === 'awaiting_momo_number')'
    
    // ── STEP 2B: MOMO NETWORK CONFIRMATION ──
    if (sessionPhase === 'awaiting_momo_network') {
        const networkInput = incomingMsg.trim().toLowerCase();
        let network = null;
        
        if (/mtn/i.test(networkInput) || networkInput === '1') network = 'mtn';
        else if (/telecel|tgo/i.test(networkInput) || networkInput === '2') network = 'tgo';
        else if (/airtel|tigo|att/i.test(networkInput) || networkInput === '3') network = 'att';
        
        if (!network) {
            return 'Please select a valid network:\n1. MTN\n2. Telecel\n3. AirtelTigo';
        }
        
        const momoNumber = activeSession?.momo_number;
        const pendingOrderId = activeSession?.pending_order_id;
        
        if (!momoNumber || !pendingOrderId) {
            console.error('[momo-flow] Missing momo_number or pending_order_id in session');
            return 'Sorry, something went wrong. Please send your MoMo number again.';
        }
        
        console.log('[momo-flow] Network confirmed:', network, 'for number:', momoNumber);
        
        // Initiate charge
        try {
            const { data: order } = await supabase
                .from('orders')
                .select('total_amount, business_name')
                .eq('id', pendingOrderId)
                .single();
            
            if (!order) {
                console.error('[momo-flow] Order not found:', pendingOrderId);
                return 'Sorry, I couldn\'t find your order. Please contact support.';
            }
            
            // Fetch vendor subaccount code (graceful fallback if missing)
            let subaccountCode = null;
            try {
                const { data: bizData } = await supabase
                    .from('businesses')
                    .select('subaccount_code')
                    .or(`name.eq.${order.business_name},business_name.eq.${order.business_name}`)
                    .maybeSingle();
                
                subaccountCode = bizData?.subaccount_code || null;
                console.log('[momo-flow] Vendor subaccount:', subaccountCode || 'none (will use main account)');
            } catch (subErr) {
                console.log('[momo-flow] Could not fetch subaccount (will use main account):', subErr.message);
            }
            
            // ── PAYMENT ROUTING: MTN uses STK push, others use payment link ──
            const { routePayment } = require('../utils/paymentRouter');
            const paymentRoute = await routePayment(
                fromNumber,
                momoNumber,
                order.total_amount,
                pendingOrderId,
                order.business_name
            );
            
            if (paymentRoute.method === 'payment_link') {
                // AirtelTigo, Telecel, or Unknown network - send payment link
                if (paymentRoute.error) {
                    console.error('[payment-link] Generation failed:', paymentRoute.error);
                    return 'Sorry, payment link generation failed. Please try again or contact the vendor directly. 🙏';
                }
                
                // Update order with payment link info
                await supabase
                    .from('orders')
                    .update({
                        payment_status: 'pending_link',
                        payment_link: paymentRoute.link,
                        payment_link_sent_at: new Date().toISOString(),
                        paystack_reference: paymentRoute.reference
                    })
                    .eq('id', pendingOrderId);
                
                // Clear checkout phase
                await supabase
                    .from('customer_sessions')
                    .update({ checkout_phase: null, pending_order_id: null })
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);
                
                // Send payment link to customer
                const linkMessage = `To complete your order, please make payment of GHS ${order.total_amount.toFixed(2)} using the secure link below 👇\n\n${paymentRoute.link}\n\nYour order will be confirmed automatically once payment is received. 😊\n\nLink expires in 30 minutes.`;
                
                return linkMessage;
            }
            
            // MTN network - use existing STK push flow
            const { chargeMomo } = require('../services/paystack');
            const customerEmail = fromNumber.replace('whatsapp:', '').replace('+', '').replace(/\D/g, '') + '@delivagh.com';
            
            console.log('[momo-flow] Initiating charge for order:', pendingOrderId);
            const chargeResult = await chargeMomo(
                customerEmail,
                order.total_amount,
                momoNumber,
                network,
                pendingOrderId,
                order.business_name,
                fromNumber,
                subaccountCode
            );
            
            if (chargeResult && chargeResult.status === true) {
                // Check if OTP or PIN is required
                if (chargeResult.data?.status === 'send_otp' || chargeResult.data?.status === 'pay_offline') {
                    console.log('[momo-flow] OTP/PIN required for payment, status:', chargeResult.data?.status);
                    
                    const reference = chargeResult.data.reference;
                    
                    // Store reference and set OTP phase
                    await supabase
                        .from('customer_sessions')
                        .update({ 
                            checkout_phase: 'awaiting_otp',
                            paystack_reference: reference,
                            pending_order_id: pendingOrderId
                        })
                        .eq('customer_phone', fromNumber)
                        .eq('business_name', selectedBusiness);
                    
                    // Update order with paystack reference
                    if (reference) {
                        await supabase
                            .from('orders')
                            .update({ paystack_reference: reference })
                            .eq('id', pendingOrderId);
                    }
                    
                    // For pay_offline, start background polling immediately
                    if (chargeResult.data?.status === 'pay_offline') {
                        console.log('[momo-flow] Starting background polling for pay_offline');
                        
                        // Start polling in background (don't await - let it run async)
                        (async () => {
                            let paymentSucceeded = false;
                            const maxAttempts = 10;
                            
                            for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                                console.log(`[momo-flow] Background poll ${attempt}/${maxAttempts}...`);
                                
                                // Wait 3 seconds between checks
                                await new Promise(resolve => setTimeout(resolve, 3000));
                                
                                // Check payment status
                                try {
                                    const verifyResponse = await fetch(`https://api.paystack.co/transaction/verify/${reference}`, {
                                        method: 'GET',
                                        headers: {
                                            'Authorization': `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
                                            'Content-Type': 'application/json'
                                        }
                                    });
                                    
                                    const verifyData = await verifyResponse.json();
                                    console.log(`[momo-flow] Background poll ${attempt} response:`, verifyData.data?.status);
                                    
                                    if (verifyData.data?.status === 'success') {
                                        console.log('[momo-flow] Payment successful! Sending confirmation...');
                                        paymentSucceeded = true;
                                        
                                        // Clear OTP phase
                                        await supabase
                                            .from('customer_sessions')
                                            .update({ 
                                                checkout_phase: null, 
                                                paystack_reference: null,
                                                pending_order_id: null,
                                                momo_number: null,
                                                momo_network: null
                                            })
                                            .eq('customer_phone', fromNumber)
                                            .eq('business_name', selectedBusiness);
                                        
                                        // Update order status to paid
                                        await supabase
                                            .from('orders')
                                            .update({ 
                                                payment_status: 'paid',
                                                order_status: 'confirmed'
                                            })
                                            .eq('id', pendingOrderId);
                                        
                                        // Send confirmation message to customer
                                        await sendWhatsApp(fromNumber, "Payment confirmed ✅ Your vendor has been notified!");
                                        
                                        break;
                                    }
                                } catch (e) {
                                    console.error('[momo-flow] Background poll error:', e.message);
                                }
                            }
                            
                            if (!paymentSucceeded) {
                                console.log('[momo-flow] Payment not completed after 30 seconds of background polling');
                            }
                        })();
                        
                        return "We've sent a payment prompt to your phone. Enter your MoMo PIN to confirm payment 🔐. This may take a moment.";
                    } else {
                        return "We've sent an OTP to your phone. Please reply with the code to complete payment 🔐";
                    }
                }
                
                // Charge initiated successfully (no OTP needed)
                console.log('[momo-flow] Charge initiated successfully');
                
                // Update order with paystack reference
                if (chargeResult.data?.reference) {
                    await supabase
                        .from('orders')
                        .update({ paystack_reference: chargeResult.data.reference })
                        .eq('id', pendingOrderId);
                }
                
                // Clear session state
                await supabase
                    .from('customer_sessions')
                    .update({ 
                        checkout_phase: null,
                        pending_order_id: null,
                        momo_number: null,
                        momo_network: null
                    })
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);
                
                return 'We\'ve sent a payment prompt to ' + momoNumber + '. Enter your MoMo PIN to confirm payment 🔐. This may take a moment.';
            } else {
                console.error('[momo-flow] Charge failed:', chargeResult);
                return 'Sorry, we couldn\'t process your payment. Please try again or contact your vendor directly.';
            }
        } catch (e) {
            console.error('[momo-flow] Charge error:', e.message);
            return 'Sorry, something went wrong with the payment. Please try again or contact your vendor directly.';
        }
    }

    if (sessionPhase === 'awaiting_contact_phone' || inferredContact) {
        phaseHint = 'contact_phone';
        logBotIntent({ intent: 'phase_contact_phone', fromNumber, business: selectedBusiness, inferred: !!inferredContact });
    } else if (sessionPhase === 'awaiting_delivery_address' || inferredAddress) {
        phaseHint = 'delivery_address';
        addressOverride = extractDeliveryAddressText(incomingMsg);
        messageForAi = addressOverride || normalizedInput;
        try {
            await supabase.from('customer_sessions')
                .update({ draft_delivery_address: addressOverride })
                .eq('customer_phone', fromNumber)
                .eq('business_name', selectedBusiness);
        } catch (e) { /* column may not exist yet */ }
        logBotIntent({ intent: 'phase_delivery_address', fromNumber, business: selectedBusiness, extracted: addressOverride, inferred: !!inferredAddress });
    } else if (sessionPhase === 'awaiting_payment_method' || inferredPayment) {
        phaseHint = 'payment_method';
        logBotIntent({ intent: 'phase_payment_method', fromNumber, business: selectedBusiness });
    } else {
        logBotIntent({ intent: 'open', fromNumber, business: selectedBusiness, normalized: messageForAi.slice(0, 80) });
    }

    // ── TRACK FREQUENT QUESTIONS ──
    trackFrequentQuestion(incomingMsg, selectedBusiness).catch(() => { });

    const businessContext = await getBusinessAiContext(selectedBusiness);
    const aiOptions = { businessContext };
    if (phaseHint) aiOptions.phaseHint = phaseHint;
    
    // ── ADD RECENT ORDER CONTEXT ──
    // If customer placed an order recently, include it so AI can reference it
    if (activeSession && activeSession.last_order_id && activeSession.last_order_time) {
        aiOptions.recentOrder = {
            last_order_id: activeSession.last_order_id,
            last_order_items: activeSession.last_order_items,
            last_order_total: activeSession.last_order_total,
            last_order_time: activeSession.last_order_time
        };
    }
    
    // ── ADD CUSTOMER FAVORITES ──
    // Get customer's favorite items (ordered 2+ times)
    const favorites = await getCustomerFavorites(fromNumber, selectedBusiness);
    if (favorites && favorites.length > 0) {
        aiOptions.favorites = favorites;
    }

    // ── RULE-BASED SHORTCUTS (avoid unnecessary AI calls) ──
    let aiResponse = null;
    const lastBotMsg = [...conversationHistory].reverse().find(h => h.role === 'assistant')?.content || '';
    const msgLowerTrimmed = messageForAi.toLowerCase().trim();
    
    // ── LEGACY SHORTCUTS (wrapped in feature flag) ──
    if (USE_LEGACY_SHORTCUTS) {
        // ── SHORTCUT 1: CHECKOUT KEYWORDS ──
        if (!aiResponse && /^(checkout|done|that'?s all|finish|complete|ready)$/i.test(msgLowerTrimmed)) {
            console.log('[shortcut] Checkout keyword detected, bypassing AI');
            
            if (!currentCart || currentCart.length === 0) {
                aiResponse = "Your cart is empty. Type 'menu' to see what we have! 🛒";
            } else {
                // Build order summary
                const cartSummary = currentCart.map(item => 
                    `${item.qty}x ${item.name} - GHS ${(item.price * item.qty).toFixed(2)}`
                ).join('\n');
                const total = currentCart.reduce((sum, item) => sum + (item.price * item.qty), 0).toFixed(2);
                
                aiResponse = `Order summary:\n${cartSummary}\nTotal: GHS ${total}\n\nPickup or Delivery?`;
                
                // Send as buttons
                const buttons = [
                    { id: 'pickup', title: 'Pickup' },
                    { id: 'delivery', title: 'Delivery' }
                ];
                
                try {
                    await sendButtonsToCustomer(fromNumber, aiResponse, buttons);
                    aiResponse = ''; // Buttons sent, don't send text
                } catch (e) {
                    console.log('[shortcut] Button send failed, will send as text');
                }
            }
        }
        
        // ── SHORTCUT 2: DELIVERY/PICKUP CHOICE ──
        if (!aiResponse && /pickup or delivery/i.test(lastBotMsg) && /^(delivery|pickup|1|2)$/i.test(msgLowerTrimmed)) {
            console.log('[shortcut] Delivery/Pickup choice detected, bypassing AI');
            
            const isDelivery = /^(delivery|1)$/i.test(msgLowerTrimmed);
            
            // Clear order-again flag if it was set
            try {
                await supabase
                    .from('customer_sessions')
                    .update({ in_order_again_flow: false })
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);
            } catch (e) {
                console.log('[shortcut] Could not clear order-again flag');
            }
            
            if (isDelivery) {
                aiResponse = "What's your delivery address?";
                
                // Set phase hint for next message
                try {
                    await supabase
                        .from('customer_sessions')
                        .update({ checkout_phase: 'awaiting_delivery_address' })
                        .eq('customer_phone', fromNumber)
                        .eq('business_name', selectedBusiness);
                } catch (e) {
                    console.log('[shortcut] Could not set delivery address phase');
                }
            } else {
                aiResponse = "Great! Pickup order. How would you like to pay?\n1. MoMo 📱\n2. Cash on pickup\nReply 1 or 2";
                
                // Send as buttons
                const buttons = [
                    { id: 'momo', title: 'MoMo' },
                    { id: 'cash', title: 'Cash' }
                ];
                
                try {
                    await sendButtonsToCustomer(fromNumber, aiResponse, buttons);
                    aiResponse = ''; // Buttons sent
                } catch (e) {
                    console.log('[shortcut] Button send failed, will send as text');
                }
            }
        }
        
        // ── SHORTCUT 3: PAYMENT METHOD CHOICE ──
        if (!aiResponse && /momo.*cash|pay.*method|reply 1 or 2/i.test(lastBotMsg) && /^(momo|cash|1|2)$/i.test(msgLowerTrimmed)) {
            console.log('[shortcut] Payment method choice detected, bypassing AI');
            
            const isMomo = /^(momo|1)$/i.test(msgLowerTrimmed);
            
            if (isMomo) {
                // MoMo payment - ask for MoMo number FIRST (not notes)
                aiResponse = "MoMo it is! 📱 What's your MoMo number or would you like to use the same number on your WhatsApp?";
                
                // Update checkout_phase to awaiting_momo_number
                try {
                    await supabase
                        .from('customer_sessions')
                        .update({ checkout_phase: 'awaiting_momo_number' })
                        .eq('customer_phone', fromNumber)
                        .eq('business_name', selectedBusiness);
                    console.log('[shortcut] Updated checkout_phase to awaiting_momo_number');
                } catch (e) {
                    console.log('[shortcut] Could not update checkout_phase:', e.message);
                }
                
                // Send as buttons
                const buttons = [
                    { id: 'same_number', title: 'Same number' },
                    { id: 'different_number', title: 'Different number' }
                ];
                
                try {
                    await sendButtonsToCustomer(fromNumber, aiResponse, buttons);
                    aiResponse = ''; // Buttons sent
                } catch (e) {
                    console.log('[shortcut] Button send failed, will send as text');
                }
            } else {
                // Cash payment - ask for special requests
                const deliveryType = lastBotMsg.includes('pickup') ? 'pickup' : 'delivery';
                
                if (deliveryType === 'delivery') {
                    aiResponse = "Cash on delivery it is! Any special requests for the kitchen, or none?";
                } else {
                    aiResponse = "Cash on pickup it is! Any special requests, or none?";
                }
                
                // Update checkout_phase to awaiting_cash_notes
                try {
                    await supabase
                        .from('customer_sessions')
                        .update({ checkout_phase: 'awaiting_cash_notes' })
                        .eq('customer_phone', fromNumber)
                        .eq('business_name', selectedBusiness);
                    console.log('[shortcut] Updated checkout_phase to awaiting_cash_notes');
                } catch (e) {
                    console.log('[shortcut] Could not update checkout_phase:', e.message);
                }
            }
        }
        
        // ── SHORTCUT 3B: CASH NOTES RECEIVED → ASK FOR CONTACT PHONE ──
        if (!aiResponse && activeSession?.checkout_phase === 'awaiting_cash_notes') {
            console.log('[shortcut] Cash notes received, asking for contact phone');
            
            // Store notes in session
            const notesText = /^(none|no|nope|nothing|nah|na)$/i.test(incomingMsg.trim()) ? '' : incomingMsg;
            
            try {
                await supabase
                    .from('customer_sessions')
                    .update({ 
                        draft_notes: notesText,
                        checkout_phase: 'awaiting_contact_phone' 
                    })
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);
                console.log('[shortcut] Stored notes and updated phase to awaiting_contact_phone');
            } catch (e) {
                console.log('[shortcut] Could not store notes:', e.message);
            }
            
            aiResponse = "Should we reach you on this WhatsApp number, or a different one? 😊";
            
            // Send as buttons
            const buttons = [
                { id: 'same_number', title: 'Same number' },
                { id: 'different_number', title: 'Different number' }
            ];
            
            try {
                await sendButtonsToCustomer(fromNumber, aiResponse, buttons);
                aiResponse = ''; // Buttons sent
            } catch (e) {
                console.log('[shortcut] Button send failed, will send as text');
            }
        }
        
        // ── SHORTCUT 4: CONTACT PHONE RESPONSE ──
        if (!aiResponse && sessionPhase === 'awaiting_contact_phone') {
            console.log('[shortcut] Contact phone phase detected');
            
            // Check if customer said "same" or clicked "Same number"
            if (/^(same|same number|this number)$/i.test(msgLowerTrimmed)) {
                console.log('[shortcut] Customer chose same number, proceeding to ORDER');
                // Let AI handle ORDER generation with contact_phone = "same"
                // Don't bypass AI here, just let it know
            } 
            // Check if customer said "different" or clicked "Different number"
            else if (/^(different|different number|another number|other number)$/i.test(msgLowerTrimmed)) {
                console.log('[shortcut] Customer chose different number, asking for it');
                aiResponse = "Please share the phone number we should reach you on 📱";
                // Keep phase as awaiting_contact_phone so next message is treated as the phone number
            }
            // Check if it looks like a phone number (they're providing the different number)
            else if (/^\+?[\d\s\-()]{9,}$/.test(msgLowerTrimmed.replace(/\s/g, ''))) {
                console.log('[shortcut] Customer provided phone number:', msgLowerTrimmed);
                // Store the contact phone and let AI generate ORDER
                try {
                    await supabase
                        .from('customer_sessions')
                        .update({ 
                            draft_contact_phone: msgLowerTrimmed.replace(/\s/g, ''),
                            checkout_phase: null // Clear phase, ready for ORDER
                        })
                        .eq('customer_phone', fromNumber)
                        .eq('business_name', selectedBusiness);
                    console.log('[shortcut] Stored contact phone, ready for ORDER');
                } catch (e) {
                    console.log('[shortcut] Could not store contact phone:', e.message);
                }
                // Let AI generate ORDER with the provided contact_phone
            }
        }
        
        // ── FIX 1: ENHANCED QUANTITY DETECTION (handles natural language) ──
        // If pending_item is set in session and customer replied with a quantity,
        // but AI didn't output CART_UPDATE, force it here
        if (!aiResponse && activeSession?.pending_item) {
            const msgTrimmed = messageForAi.trim();
            
            // FIX 1 — Use extractQuantity utility to handle natural language
            const quantity = extractQuantity(msgTrimmed);
            
            if (quantity) {
                const itemName = activeSession.pending_item;
                
                console.log(`[quantity-fallback] Natural language qty detected: '${messageForAi}' → ${quantity} for pending_item: ${itemName}`);
                
                // Find item in menu to get price (case-insensitive search)
                const menuItem = (menuItems || []).find(m => 
                    m.item_name.toLowerCase() === itemName.toLowerCase()
                );
                
                if (menuItem) {
                    const price = parseFloat(menuItem.item_price);
                    const total = (price * quantity).toFixed(2);
                    
                    console.log('[quantity-fallback] Found menu item, price:', price, 'total:', total);
                    
                    // Build CART_UPDATE response with the actual menu item name (proper casing)
                    aiResponse = `Got it! 🛒\nCART_UPDATE:{"items":[{"name":"${menuItem.item_name}","price":${price},"qty":${quantity}}]}\n${quantity}x ${menuItem.item_name} - GHS ${total}\nTotal: GHS ${total}\n\nAdded! Type 'menu' to add more or 'checkout' when ready.`;
                    
                    console.log('[quantity-fallback] Generated CART_UPDATE response');
                    
                    // FIX 1 — Clear pending_item from session after use
                    try {
                        await supabase
                            .from('customer_sessions')
                            .update({ pending_item: null })
                            .eq('customer_phone', fromNumber)
                            .eq('business_name', selectedBusiness);
                        console.log('[quantity-fallback] Cleared pending_item from session');
                    } catch (e) {
                        console.log('[quantity-fallback] Could not clear pending_item:', e.message);
                    }
                } else {
                    console.log('[quantity-fallback] Item not found in menu:', itemName);
                    // Item not found - let AI handle it but prevent infinite loop
                    aiResponse = `I couldn't find "${itemName}" in our menu. Please type 'menu' to see available items, or tell me what you'd like to order.`;
                    
                    // Clear pending_item to prevent loop
                    try {
                        await supabase
                            .from('customer_sessions')
                            .update({ pending_item: null })
                            .eq('customer_phone', fromNumber)
                            .eq('business_name', selectedBusiness);
                    } catch (e) {
                        console.log('[quantity-fallback] Could not clear pending_item:', e.message);
                    }
                }
            } else {
                // Customer didn't reply with a recognizable quantity - let AI handle it
                console.log('[quantity-fallback] No valid quantity detected in:', messageForAi, '| letting AI handle');
            }
        }
    } // END USE_LEGACY_SHORTCUTS
    
    // If no shortcut matched, call AI
    if (!aiResponse) {
        aiResponse = await processMessage(messageForAi, selectedBusiness, menuItems || [], conversationHistory, currentCart, customerName, aiOptions);
    }
    
    console.log('AI Response:', aiResponse);
    
    // ── PERSIST pending_item WHEN AI ASKS FOR QUANTITY (only if not using legacy shortcuts) ──
    if (!USE_LEGACY_SHORTCUTS && aiResponse && /how many (.+?) would you like/i.test(aiResponse)) {
        const match = aiResponse.match(/how many (.+?) would you like/i);
        const itemName = match ? match[1].trim() : null;
        if (itemName) {
            console.log('[pending-item] AI asked for quantity of:', itemName, '- saving to session');
            try {
                await supabase
                    .from('customer_sessions')
                    .update({ pending_item: itemName })
                    .eq('customer_phone', fromNumber)
                    .eq('business_name', selectedBusiness);
                console.log('[pending-item] Saved to Supabase session');
            } catch (e) {
                console.log('[pending-item] Could not save to session:', e.message);
            }
        }
    }

    // ── DETECT MENU LISTING IN AI RESPONSE ──
    // If AI is listing menu items OR mentions showing the menu, send interactive list instead
    const menuListingPattern = /(?:menu|check|here|items?)[\s\S]*?(?:\n\s*\d+\.\s+\w+|\d+\.\s+\w+.*?GHS)/i;
    const menuMentionPattern = /(?:check our menu|see our menu|show.*menu|here'?s? (?:the|our) menu)/i;
    
    if ((menuListingPattern.test(aiResponse) || menuMentionPattern.test(aiResponse)) && menuItems && menuItems.length > 0) {
        console.log('[menu-detect] AI response mentions menu, sending interactive list instead');
        const menuResult = await buildMenuReplyForBusiness(selectedBusiness, fromNumber);
        if (menuResult === '[INTERACTIVE_LIST_SENT]') {
            // Store a simple message in conversation history instead of the full menu text
            await supabase.from('conversation_history').insert([
                { customer_phone: fromNumber, business_name: selectedBusiness, role: 'user', content: incomingMsg },
                { customer_phone: fromNumber, business_name: selectedBusiness, role: 'assistant', content: aiResponse.replace(/\n\s*\d+\..*$/gm, '').trim() + ' [INTERACTIVE_LIST_SENT]' }
            ]);
            return ''; // Interactive list already sent
        } else {
            // Interactive list failed, return the AI response (which might be fallback text menu)
            console.log('[menu-detect] Interactive list failed, using AI response as fallback');
        }
    }

    // ── DETECT AND SAVE CORRECTIONS ──
    detectAndSaveCorrection(incomingMsg, conversationHistory, selectedBusiness, fromNumber).catch(() => { });

    const cartNonEmpty = Array.isArray(currentCart) && currentCart.length > 0;
    const priorAssistantText = [...conversationHistory].reverse().find(h => h.role === 'assistant')?.content || '';
    const notAlreadyOrdered = !/\[ORDER_SAVED\]/i.test(priorAssistantText);
    const noOrderInResponse = !aiResponse.includes('ORDER:');

    const phoneReply = messageLooksLikePhoneNumber(incomingMsg) && (phaseHint === 'contact_phone' || assistantAskedForContactPhone(priorAssistantText));

    const shouldForceOrderCompletion =
        cartNonEmpty && noOrderInResponse && notAlreadyOrdered &&
        (phoneReply ||
            (isShortAffirmation(incomingMsg) && botSoundedReadyToPlace(priorAssistantText)) ||
            botCommittedToPlacingInThisResponse(aiResponse));

    if (shouldForceOrderCompletion) {
        console.log('Forcing order completion — reason: phoneReply=' + phoneReply + ' affirmation=' + isShortAffirmation(incomingMsg) + ' committed=' + botCommittedToPlacingInThisResponse(aiResponse));
        try {
            const forced = await forceOrderCompletionGroq({
                businessName: selectedBusiness,
                menuItems: menuItems || [],
                currentCart,
                conversationHistory: [...conversationHistory, { role: 'user', content: incomingMsg }, { role: 'assistant', content: aiResponse }],
                customerName,
                businessContext
            });
            console.log('forceOrderCompletionGroq returned:', forced);
            if (forced && forced.includes('ORDER:')) {
                const orderLineMatch = forced.match(/ORDER:\{[\s\S]*\}/);
                if (orderLineMatch) {
                    aiResponse = (aiResponse && aiResponse.trim().length > 0 ? aiResponse.replace(/\s*$/, '') + '\n\n' : '') + orderLineMatch[0];
                    console.log('Injected forced ORDER into aiResponse');
                }
            }
        } catch (e) {
            console.log('forceOrderCompletionGroq error:', e.message);
        }
    }

    await supabase.from('conversation_history').insert([
        { customer_phone: fromNumber, business_name: selectedBusiness, role: 'user', content: incomingMsg }
    ]);

    // ── PARSE [BUTTONS: ...] DIRECTIVE FROM AI RESPONSE ──
    const buttonDirectiveMatch = aiResponse.match(/\[BUTTONS:\s*([^\]]+)\]/i);
    if (buttonDirectiveMatch) {
        const buttonTitles = buttonDirectiveMatch[1].split(',').map(b => b.trim()).filter(Boolean).slice(0, 3); // WhatsApp max 3 buttons
        // Remove the directive from the message text
        const messageText = aiResponse.replace(/\[BUTTONS:\s*[^\]]+\]/gi, '').trim();
        
        if (buttonTitles.length > 0 && messageText) {
            const buttons = buttonTitles.map((title, i) => ({
                id: 'ai_btn_' + i + '_' + title.toLowerCase().replace(/\s+/g, '_'),
                title: title.slice(0, 20)
            }));
            
            // Send as interactive buttons
            const sent = await sendInteractiveButtons(fromNumber, messageText, buttons);
            if (sent) {
                // Store in conversation history
                await supabase.from('conversation_history').insert([
                    { customer_phone: fromNumber, business_name: selectedBusiness, role: 'assistant', content: aiResponse }
                ]);
                return ''; // Buttons already sent
            }
            // If button send failed, fall through to text
            aiResponse = messageText;
        }
    }

    // ── CART UPDATE ──
    if (aiResponse.includes('CART_UPDATE:')) {
        const cartJson = extractLabeledJsonPayload(aiResponse, 'CART_UPDATE');
        if (cartJson) {
            try {
                const cartAction = JSON.parse(cartJson);
                const { data: existingCart } = await supabase.from('carts').select('*').eq('customer_phone', fromNumber).eq('business_name', selectedBusiness).limit(1);
                
                let mergedItems = [];
                if (existingCart && existingCart.length > 0 && existingCart[0].items) {
                    // Merge existing items with new items
                    const existingItems = existingCart[0].items;
                    const itemMap = new Map();
                    
                    // Add existing items to map
                    existingItems.forEach(item => {
                        itemMap.set(item.name.toLowerCase(), item);
                    });
                    
                    // Add or update with new items
                    cartAction.items.forEach(newItem => {
                        const key = newItem.name.toLowerCase();
                        if (itemMap.has(key)) {
                            // Item exists, add quantities
                            const existing = itemMap.get(key);
                            existing.qty += newItem.qty;
                        } else {
                            // New item, add to map
                            itemMap.set(key, { ...newItem });
                        }
                    });
                    
                    // Convert map back to array
                    mergedItems = Array.from(itemMap.values());
                } else {
                    // No existing cart, use new items
                    mergedItems = cartAction.items;
                }
                
                const total = mergedItems.reduce((sum, i) => sum + (i.price * i.qty), 0);
                
                if (existingCart && existingCart.length > 0) {
                    await supabase.from('carts').update({ items: mergedItems, total, updated_at: new Date().toISOString() }).eq('id', existingCart[0].id);
                } else {
                    await supabase.from('carts').insert([{ customer_phone: fromNumber, business_name: selectedBusiness, items: mergedItems, total }]);
                }
            } catch (e) { console.log('Cart parse error:', e.message); }
        }
    }

    let cleanResponse = cleanAiReplyForUser(aiResponse);
    cleanResponse = sanitizeBotReply(cleanResponse);
    cleanResponse = normalizeMoneyDisplay(cleanResponse);

    let orderSavedOk = false;

    // ── ORDER ──
    if (aiResponse.includes('ORDER:')) {
        let orderJson = extractLabeledJsonPayload(aiResponse, 'ORDER');
        if (!orderJson) {
            const fallbackMatch = aiResponse.match(/ORDER:\s*(\{[\s\S]*?\})\s*(?:\n|$)/);
            if (fallbackMatch) { orderJson = fallbackMatch[1]; console.log('Used fallback ORDER regex extraction'); }
        }
        if (orderJson) {
            try {
                const order = JSON.parse(orderJson);
                let momoNumber = order.momo_number || '';
                if (momoNumber === 'same') momoNumber = fromNumber.replace('whatsapp:', '').replace('+', '');

                const settings = await getBusinessSettings(selectedBusiness);
                const initialStatus = settings.auto_accept ? 'confirmed' : 'pending';
                const orderCustomerName = await resolveCustomerNameForOrder(fromNumber, selectedBusiness, customerName);
                
                // TASK 5 — Fix contact_phone "same" being saved to orders
                // Use draft_contact_phone from session if available, otherwise use order.contact_phone
                const contactPhoneHint = (activeSession && activeSession.draft_contact_phone) || order.contact_phone;
                let resolvedContactPhone = resolveContactPhoneForOrder(fromNumber, contactPhoneHint);
                
                // Additional check: if still "same" or empty, use WhatsApp number
                if (!resolvedContactPhone || 
                    resolvedContactPhone.toLowerCase() === 'same' || 
                    resolvedContactPhone.toLowerCase() === 'same number') {
                    resolvedContactPhone = fromNumber.replace('whatsapp:+', '').replace('whatsapp:', '').replace('+', '');
                }
                
                // TASK 6 — Ensure momo_number and momo_network saved on order
                const { detectNetwork } = require('../utils/detectNetwork');
                const detectedNetwork = momoNumber ? detectNetwork(momoNumber) : null;
                const networkLower = detectedNetwork ? detectedNetwork.toLowerCase() : null;
                
                console.log('[order-save] momo_number:', momoNumber || 'none', '| momo_network:', networkLower || 'none');

                const orderPayload = {
                    customer_phone: fromNumber,
                    customer_name: orderCustomerName,
                    contact_phone: resolvedContactPhone,
                    items: order.items,
                    status: initialStatus,
                    payment_status: 'unpaid',
                    delivery_type: order.delivery_type || 'pending_selection',
                    delivery_address: order.address || addressOverride || (activeSession && activeSession.draft_delivery_address) || null,
                    business_name: selectedBusiness,
                    notes: order.notes || (activeSession && activeSession.draft_notes) || null,
                    total_amount: (() => {
                        const priceMap = {};
                        (menuItems || []).forEach(item => { priceMap[item.item_name.toLowerCase()] = parseFloat(item.item_price); });
                        let liveTotal = 0;
                        const matches = (order.items || '').match(/(\d+)x\s+([^,\n]+)/g) || [];
                        matches.forEach(m => {
                            const p = m.match(/(\d+)x\s+(.+)/);
                            if (p) {
                                const qty = parseInt(p[1]);
                                const name = p[2].trim().replace(/\s*-\s*GHS.*/i, '').trim();
                                const price = priceMap[name.toLowerCase()];
                                if (price) liveTotal += qty * price;
                            }
                        });
                        return liveTotal > 0 ? liveTotal : parseFloat(order.total) || null;
                    })(),
                    payment_method: order.payment_method || 'cash',
                    momo_number: momoNumber || null,
                    momo_network: networkLower || null
                };

                let savedOrder = null;
                let orderInsertError = null;
                const duplicateOrder = await findRecentDuplicateOrder({
                    customerPhone: fromNumber,
                    businessName: selectedBusiness,
                    items: orderPayload.items
                });

                if (duplicateOrder) {
                    savedOrder = [duplicateOrder];
                    orderSavedOk = true;
                    console.log('Duplicate order detected, reusing existing order:', duplicateOrder.id);
                } else {
                    ({ data: savedOrder, error: orderInsertError } = await supabase.from('orders').insert([orderPayload]).select());
                }

                if (!duplicateOrder && orderInsertError && /contact_phone/i.test(orderInsertError.message || '')) {
                    console.log('orders.contact_phone not found; retrying without contact_phone');
                    const { contact_phone, ...legacyPayload } = orderPayload;
                    ({ data: savedOrder, error: orderInsertError } = await supabase.from('orders').insert([legacyPayload]).select());
                }

                if (!duplicateOrder && orderInsertError) {
                    console.log('Order insert error:', orderInsertError.message);
                } else if (savedOrder && savedOrder.length > 0) {
                    orderSavedOk = true;
                    console.log('Order saved successfully:', savedOrder[0].id);

                    // ── TRACK POPULAR ITEMS (learning) ──
                    trackPopularItem(selectedBusiness, order.items, orderCustomerName).catch(() => { });
                    
                    // ── TRACK CUSTOMER FAVORITES ──
                    trackCustomerFavorites(fromNumber, selectedBusiness, order.items).catch(() => { });
                    
                    // ── STORE ORDER SUMMARY IN SESSION FOR CONTEXT ──
                    // This allows AI to reference the order even after history is cleared
                    await supabase.from('customer_sessions').update({
                        last_order_id: savedOrder[0].id,
                        last_order_items: order.items,
                        last_order_total: order.total,
                        last_order_time: new Date().toISOString()
                    }).eq('customer_phone', fromNumber).eq('business_name', selectedBusiness);
                    console.log('[session] Stored order summary for context');
                }

                if (orderSavedOk) {
                    // Clear cart after successful order
                    await supabase.from('carts').delete().eq('customer_phone', fromNumber).eq('business_name', selectedBusiness);
                    
                    // Smart history clearing: Only clear after 10 minutes of inactivity
                    // This keeps context for immediate follow-ups while saving tokens long-term
                    setTimeout(async () => {
                        try {
                            // Check if customer has sent any messages in last 10 minutes
                            const { data: recentMessages } = await supabase
                                .from('conversation_history')
                                .select('created_at')
                                .eq('customer_phone', fromNumber)
                                .eq('business_name', selectedBusiness)
                                .gte('created_at', new Date(Date.now() - 10 * 60 * 1000).toISOString())
                                .limit(1);
                            
                            // Only clear if no recent activity
                            if (!recentMessages || recentMessages.length === 0) {
                                await supabase
                                    .from('conversation_history')
                                    .delete()
                                    .eq('customer_phone', fromNumber)
                                    .eq('business_name', selectedBusiness);
                                console.log('[history] Cleared after 10 minutes of inactivity');
                            } else {
                                console.log('[history] Keeping history - customer still active');
                            }
                        } catch (e) {
                            console.log('[history] Clear error:', e.message);
                        }
                    }, 10 * 60 * 1000); // 10 minutes
                    console.log('[history] Scheduled clear in 10 minutes if inactive');
                }

                if (settings.auto_accept && savedOrder && savedOrder.length > 0) {
                    const orderId = savedOrder[0].id;
                    const shortId = orderId.substring(0, 8).toUpperCase();
                    console.log('[auto-accept] Sending confirmation for order', shortId);
                    
                    // Send auto-confirm WhatsApp notification to customer
                    try {
                        let contactLine = '';
                        try {
                            const { data: bizContact } = await supabase.from('businesses').select('contact_number').eq('name', selectedBusiness).maybeSingle();
                            if (bizContact?.contact_number) contactLine = '\n📞 Reach us on ' + bizContact.contact_number;
                        } catch (_) {}
                        
                        if (order.payment_method === 'momo') {
                            // MoMo order auto-confirm - send confirmation message
                            const confirmMsg = '✅ Your order #' + shortId + ' has been confirmed! 🎉\n\nWe\'ll send you a payment prompt shortly.' + contactLine;
                            await sendWhatsApp(fromNumber, confirmMsg);
                            console.log('[auto-accept] MoMo confirmation sent');
                            
                            // TASK 3 — Wire triggerKoraIfMomo into auto-accept flow
                            const { triggerKoraIfMomo } = require('../utils/koraHelper');
                            console.log('[auto-accept] Kora trigger called for order:', orderId);
                            await triggerKoraIfMomo(orderId);
                        } else {
                            // Cash order auto-confirm
                            const confirmMsg = '✅ Your order #' + shortId + ' has been confirmed! 🎉\nPlease have GHS ' + order.total + ' ready on ' + (order.delivery_type === 'delivery' ? 'delivery' : 'pickup') + '.' + contactLine;
                            await sendWhatsApp(fromNumber, confirmMsg);
                            console.log('[auto-accept] Cash order confirmation sent');
                        }
                    } catch (e) {
                        console.log('[auto-accept] Notify error:', e.message);
                    }
                }

            } catch (e) { console.log('Order save error:', e.message); }
        } else {
            console.log('ORDER: tag found but JSON extraction failed. Raw snippet:', aiResponse.slice(0, 300));
        }

        if (!orderSavedOk) {
            cleanResponse = 'Sorry, I could not place your order right now due to a temporary issue. Please reply *Place order* and I will retry.';
        } else {
            // Always add vendor contact number after order is placed
            let contactLine = '';
            try {
                let bizContact = null;
                const { data: d1 } = await supabase.from('businesses').select('contact_number').eq('name', selectedBusiness).maybeSingle();
                if (d1) bizContact = d1;
                if (!bizContact) {
                    const { data: d2 } = await supabase.from('businesses').select('contact_number').eq('business_name', selectedBusiness).maybeSingle();
                    if (d2) bizContact = d2;
                }
                if (bizContact?.contact_number && String(bizContact.contact_number).trim()) {
                    contactLine = '\n📞 Vendor: ' + String(bizContact.contact_number).trim();
                    console.log('[order-placed] Adding vendor contact to confirmation:', bizContact.contact_number);
                }
            } catch (e) { console.log('contact fetch error:', e.message); }
            
            // Add vendor contact to the response
            if (contactLine) {
                cleanResponse = cleanResponse.trim() + contactLine;
            }
        }

        const assistantStore = orderSavedOk ? cleanResponse + '\n[ORDER_SAVED]' : cleanResponse;
        await supabase.from('conversation_history').insert([{ customer_phone: fromNumber, business_name: selectedBusiness, role: 'assistant', content: assistantStore }]);
        await persistCheckoutPhase(fromNumber, selectedBusiness, cleanResponse, aiResponse);
        return cleanResponse;
    }

    // ── SMART BUTTON DETECTION ──
    const responseLower = cleanResponse.toLowerCase();
    let buttonsSent = false;
    
    // Pattern 1: Pickup or Delivery choice
    if ((/\bpickup\b/i.test(cleanResponse) || /\bpick.?up\b/i.test(cleanResponse)) && 
        (/\bdeliver/i.test(cleanResponse) || /\bdelivery\b/i.test(cleanResponse))) {
        buttonsSent = await sendInteractiveButtons(fromNumber, cleanResponse, [
            { id: 'pickup', title: 'Pickup' },
            { id: 'delivery', title: 'Delivery' }
        ]);
    }
    // Pattern 2: Payment method choice
    else if (/\b(momo|mobile money)\b/i.test(cleanResponse) && /\b(cash|pay on)\b/i.test(cleanResponse) && /\b(pay|payment|prefer)\b/i.test(cleanResponse)) {
        buttonsSent = await sendInteractiveButtons(fromNumber, cleanResponse, [
            { id: 'momo', title: 'MoMo' },
            { id: 'cash', title: 'Cash' }
        ]);
    }
    // Pattern 3: Same or different number
    else if (/\b(same|this)\b/i.test(cleanResponse) && /\b(different|another)\b/i.test(cleanResponse) && /\b(number|phone|contact)\b/i.test(cleanResponse)) {
        buttonsSent = await sendInteractiveButtons(fromNumber, cleanResponse, [
            { id: 'same', title: 'Same number' },
            { id: 'different', title: 'Different number' }
        ]);
    }
    // Pattern 4: Picture request
    else if (/\b(picture|photo|image)\b/i.test(cleanResponse) && /\b(see|show|view|like)\b/i.test(cleanResponse) && /\?/.test(cleanResponse)) {
        buttonsSent = await sendInteractiveButtons(fromNumber, cleanResponse, [
            { id: 'yes', title: 'Yes, show me' },
            { id: 'no', title: 'No thanks' }
        ]);
    }
    // Pattern 5: Add item upsell
    else if (/\b(would you like to add|want to add)\b/i.test(cleanResponse) && /\?/.test(cleanResponse)) {
        buttonsSent = await sendInteractiveButtons(fromNumber, cleanResponse, [
            { id: 'yes', title: 'Yes, add it' },
            { id: 'no', title: 'No thanks' }
        ]);
    }

    await supabase.from('conversation_history').insert([{ customer_phone: fromNumber, business_name: selectedBusiness, role: 'assistant', content: cleanResponse }]);
    await persistCheckoutPhase(fromNumber, selectedBusiness, cleanResponse, aiResponse);
    
    // If buttons were sent, return empty string to avoid duplicate text message
    return buttonsSent ? '' : cleanResponse;
    } catch (error) {
        console.error('[getBotReply] Unexpected error:', error.message, error.stack);
        console.error('[getBotReply] Error details:', {
            fromNumber,
            incomingMsg: rawIncomingMsg,
            errorName: error.name,
            errorMessage: error.message
        });
        throw error; // Re-throw so handleMetaMessage can catch and send error message
    }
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

async function notifyCustomer(req, res) {
    const { customerPhone, orderId, status, deliveryType } = req.body;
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
                // MoMo payment flow - confirmation message only (STK push handled by triggerKoraIfMomo)
                message = 'Your order has been accepted! 🎉\n\nWe\'ll send you a payment prompt shortly.' + vendorContact;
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
        
        // TASK 2 — Wire triggerKoraIfMomo into /whatsapp/notify
        if (status === 'confirmed') {
            const { triggerKoraIfMomo } = require('../utils/koraHelper');
            console.log('[notify] Kora trigger called for confirmed order:', orderId);
            await triggerKoraIfMomo(orderId);
        }
        
        res.json({ success: true });
    } catch (e) {
        console.log('notifyCustomer sendWhatsApp error:', { status, orderId, deliveryType, customerPhone, error: e?.message || e });
        res.status(500).json({ success: false, error: e?.message || 'sendWhatsApp failed' });
    }
}

async function broadcastMessage(req, res) {
    const { businessName, message } = req.body;
    if (!businessName || !message) return res.status(400).json({ success: false, error: 'businessName and message required' });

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
        console.log('handleMetaMessage calling getBotReply for ' + fromNumber);
        reply = await getBotReply(incomingMsg, fromNumber, meta);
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