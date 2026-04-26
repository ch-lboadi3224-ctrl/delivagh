/**
 * Typo-tolerant keywords, checkout phase helpers, safe reply cleanup, and input sanitization.
 */

const CHECKOUT_SYNONYMS = [
    [/^checkot$/i, 'checkout'],
    [/^(check|chek|chec|chck)(out|ot|oit|outt)$/i, 'checkout'],
    [/^(check|chek)\s*(out|ot)$/i, 'checkout'],
    [/^chekout$/i, 'checkout'],
    [/^checout$/i, 'checkout'],
    [/^chckout$/i, 'checkout']
];

const DELIVERY_SYNONYMS = [
    [/^delivry$/i, 'delivery'],
    [/^delvery$/i, 'delivery'],
    [/^delievery$/i, 'delivery'],
    [/^dilivery$/i, 'delivery']
];

const PICKUP_SYNONYMS = [
    [/^picup$/i, 'pickup'],
    [/^pickuo$/i, 'pickup'],
    [/^pikup$/i, 'pickup']
];

function normalizeTypos(raw) {
    if (raw == null || typeof raw !== 'string') return '';
    let t = raw.trim();
    if (!t) return t;
    const lower = t.toLowerCase();
    for (const [re, rep] of CHECKOUT_SYNONYMS) { if (re.test(lower)) return rep; }
    for (const [re, rep] of DELIVERY_SYNONYMS) { if (re.test(lower)) return rep; }
    for (const [re, rep] of PICKUP_SYNONYMS) { if (re.test(lower)) return rep; }
    if (lower === '1' || lower === 'one' || lower === 'momo' || lower === 'mobile money') return t;
    if (lower === '2' || lower === 'two' || lower === 'cash') return t;
    return t;
}

/**
 * Sanitize raw customer input — strip control chars, limit length.
 * Use this at the entry point of getBotReply before any processing.
 */
function sanitizeUserInput(text) {
    if (!text || typeof text !== 'string') return '';
    return text
        .slice(0, 1000)
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .trim();
}

/** Extract address from "no the address is X" / "address: X" / plain X */
function extractDeliveryAddressText(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let s = raw.trim();
    const m1 = s.match(/(?:^|\s)(?:no,?\s*)?(?:the\s+)?address\s+is\s+(.+)$/i);
    if (m1) return m1[1].trim();
    const m2 = s.match(/^address\s*:\s*(.+)$/i);
    if (m2) return m2[1].trim();
    const m3 = s.match(/^deliver(?:y)?\s+(?:to|at)\s+(.+)$/i);
    if (m3) return m3[1].trim();
    return s;
}

function assistantAskedForDeliveryAddress(text) {
    if (!text) return false;
    const t = text.toLowerCase();
    return (
        /delivery address/.test(t) ||
        /what'?s your (delivery )?address/.test(t) ||
        /where should we deliver/.test(t) ||
        /send (your |the )?address/.test(t) ||
        /your (delivery )?address\?/.test(t) ||
        /drop( your)? (off )?at/.test(t)
    );
}

function assistantAskedForContactPhone(text) {
    if (!text) return false;
    const t = text.toLowerCase();
    return (
        /vendor (can )?call/.test(t) ||
        /call you on/.test(t) ||
        /different number/.test(t) ||
        /phone number to call/.test(t) ||
        /reply \*same\*/.test(t) ||
        /should the vendor call/.test(t) ||
        /whatsapp number/.test(t) ||
        /number (to|for) (call|reach)/.test(t) ||
        /contact (phone|number)/.test(t) ||
        /reach you on/.test(t) ||
        /number should we (use|call|reach)/.test(t) ||
        /what'?s the different/.test(t) ||
        /share.*number/.test(t) ||
        /like us to reach you/.test(t) ||
        /should we (use|reach|call) you/.test(t)
    );
}

const BANNED_PHRASES = [
    { re: /not a valid menu item/gi, rep: '' },
    { re: /invalid menu item/gi, rep: '' },
    { re: /i didn't quite get that/gi, rep: '' },
    { re: /didn't quite understand/gi, rep: '' },
    { re: /invalid format/gi, rep: '' },
    { re: /got cut off/gi, rep: '' },
    { re: /conversation (was )?cut off/gi, rep: '' },
    { re: /to recap[,:\s]*/gi, rep: '' },
    { re: /seems like we had a (previous )?conversation/gi, rep: '' },
    { re: /looks like it got cut off/gi, rep: '' }
];

function sanitizeBotReply(text) {
    if (!text) return text;
    let s = text;
    for (const { re, rep } of BANNED_PHRASES) { s = s.replace(re, rep); }
    s = s.replace(/\n{3,}/g, '\n\n').trim();
    return s;
}

function normalizeMoneyDisplay(text) {
    if (!text) return text;
    return text.replace(/\bGHS\s*(\d+)(?![\d.])/g, (_, n) => 'GHS ' + parseFloat(n).toFixed(2));
}

function logBotIntent(payload) {
    try {
        console.log('[delivagh-bot]', JSON.stringify({ t: new Date().toISOString(), ...payload }));
    } catch (e) {
        console.log('[delivagh-bot]', payload);
    }
}

module.exports = {
    normalizeTypos,
    sanitizeUserInput,
    extractDeliveryAddressText,
    assistantAskedForDeliveryAddress,
    assistantAskedForContactPhone,
    sanitizeBotReply,
    normalizeMoneyDisplay,
    logBotIntent
};