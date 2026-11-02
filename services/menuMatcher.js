/**
 * Menu Matcher
 *
 * Deterministic understanding of customer text: finds menu items mentioned in a
 * message (whole words, small typos, plurals), the quantity attached to each,
 * and a few message types (questions, greetings, negatives).
 */

const MAX_QTY = 50;

const STOP = new Set(['and', 'with', 'the', 'of', 'a', 'an', 'n']);

// Words that may sit between a quantity and the item ("2 plates of jollof").
const FILLER = new Set(['of', 'x', 'plate', 'plates', 'pack', 'packs', 'portion', 'portions', 'bottle', 'bottles',
    'piece', 'pieces', 'pcs', 'more', 'extra', 'order', 'orders', 'box', 'boxes', 'bowl', 'bowls', 'cup', 'cups', 'the']);

const NUMBER_WORDS = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
    eighteen: 18, nineteen: 19, twenty: 20, couple: 2, single: 1,
};

// Words that carry no meaning beyond "I want this" — used to decide whether a
// sentence is a plain order or something richer that needs the AI.
const ORDER_WORDS = new Set(['i', 'want', 'wan', 'need', 'get', 'me', 'give', 'can', 'could', 'may', 'have', 'some',
    'like', 'would', 'id', 'please', 'pls', 'plz', 'abeg', 'add', 'also', 'plus', 'too', 'for', 'my', 'buy',
    'order', 'chop', 'make', 'gimme', 'want', 'fit', 'it', 'just', 'only', 'send', 'bring', 'lemme', 'let', 'and', 'with', 'of', 'a', 'an',
    'the', 'x', 'more', 'extra', 'oh', 'o', 'ok', 'okay', 'sir', 'madam', 'boss', 'chale', 'charlie', 'bro', 'sis']);

function normalize(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/['’`]/g, '')
        .replace(/(\d)([a-z])/g, '$1 $2')
        .replace(/([a-z])(\d)/g, '$1 $2')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function tokens(text) {
    const n = normalize(text);
    return n ? n.split(' ') : [];
}

function stem(t) {
    if (t.length > 3 && t.endsWith('es') && /(ch|sh|x|s)es$/.test(t)) return t.slice(0, -2);
    if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
    return t;
}

function editDistanceAtMostOne(a, b) {
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    let j = 0;
    let edits = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { i++; j++; continue; }
        if (++edits > 1) return false;
        if (a.length > b.length) i++;
        else if (b.length > a.length) j++;
        else { i++; j++; }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
}

function tokenMatches(msgToken, itemToken) {
    if (msgToken === itemToken) return true;
    // Small typos only on longer words, so "ok" never matches "okro" and "rice" never matches "nice".
    return msgToken.length >= 5 && itemToken.length >= 5 && editDistanceAtMostOne(msgToken, itemToken);
}

function numberValue(token) {
    if (token == null) return null;
    if (/^\d+$/.test(token)) return parseInt(token, 10);
    return NUMBER_WORDS[token] ?? null;
}

/**
 * Quantity from a whole reply such as "2", "just one", "3 please", "make it 4".
 * Whole words only, so "none" or "done" never read as 1.
 */
function parseQuantity(text) {
    const found = tokens(text).map(numberValue).filter(v => v != null);
    if (found.length === 0) return null;
    return found[0];
}

function itemTokens(item) {
    return tokens(item.item_name).filter(t => !STOP.has(t)).map(stem);
}

/**
 * Find menu items mentioned in a message.
 * Returns { matches: [{ item, qty }], ambiguous: [{ candidates, qty }], leftover }
 * where qty is null when the customer did not say a number, and leftover counts
 * words that are neither item names, numbers nor plain ordering words.
 */
function findMenuMentions(text, menuItems) {
    const raw = tokens(text);
    const content = raw.map((t, pos) => ({ t: stem(t), pos })).filter(c => !STOP.has(raw[c.pos]));
    const items = (menuItems || []).map(item => ({ item, toks: itemTokens(item) })).filter(x => x.toks.length > 0);
    const mentions = [];

    let i = 0;
    while (i < content.length) {
        let bestLen = 0;
        let best = [];
        for (const entry of items) {
            let longest = 0;
            for (let s = 0; s < entry.toks.length; s++) {
                let run = 0;
                while (i + run < content.length && s + run < entry.toks.length && tokenMatches(content[i + run].t, entry.toks[s + run])) run++;
                if (run > longest) longest = run;
            }
            if (longest === 0) continue;
            if (longest > bestLen) { bestLen = longest; best = [entry]; }
            else if (longest === bestLen) best.push(entry);
        }
        if (bestLen === 0) { i++; continue; }
        const full = best.filter(e => e.toks.length === bestLen);
        const chosen = full.length === 1 ? full : best;
        mentions.push({
            candidates: chosen.map(e => e.item),
            firstPos: content[i].pos,
            lastPos: content[i + bestLen - 1].pos,
        });
        i += bestLen;
    }

    // Quantities: a number just before the item wins; otherwise one just after it.
    const used = new Set();
    const before = m => {
        for (let p = m.firstPos - 1, hops = 0; p >= 0 && hops < 3; p--, hops++) {
            const v = numberValue(raw[p]);
            if (v != null) return { v, p };
            if (raw[p] === 'a' || raw[p] === 'an') return { v: 1, p };
            if (!FILLER.has(raw[p])) return null;
        }
        return null;
    };
    const after = m => {
        for (let p = m.lastPos + 1, hops = 0; p < raw.length && hops < 2; p++, hops++) {
            const v = numberValue(raw[p]);
            if (v != null) return { v, p };
            if (raw[p] !== 'x') return null;
        }
        return null;
    };
    // "jollof 2 waakye 3": numbers come after each item, so read them that way.
    const postfix = mentions.length > 0 && !before(mentions[0]) && after(mentions[0]);
    for (const m of mentions) {
        const b = postfix ? after(m) : before(m);
        if (b) { m.qty = b.v; used.add(b.p); }
    }
    for (const m of mentions) {
        if (m.qty != null) continue;
        const a = after(m);
        if (a && !used.has(a.p)) { m.qty = a.v; used.add(a.p); }
    }

    const covered = new Set();
    for (const m of mentions) for (let p = m.firstPos; p <= m.lastPos; p++) covered.add(p);
    const leftover = raw.filter((t, p) => !covered.has(p) && !used.has(p) && numberValue(t) == null && !ORDER_WORDS.has(t) && !FILLER.has(t)).length;
    // A number not attached to any menu item usually means an item we didn't recognise ("2 pizza").
    const unusedNumbers = raw.filter((t, p) => !used.has(p) && /^\d+$|^(two|three|four|five|six|seven|eight|nine|ten)$/.test(t)).length;

    return {
        matches: mentions.filter(m => m.candidates.length === 1).map(m => ({ item: m.candidates[0], qty: m.qty ?? null })),
        ambiguous: mentions.filter(m => m.candidates.length > 1).map(m => ({ candidates: m.candidates, qty: m.qty ?? null })),
        leftover,
        unusedNumbers,
    };
}

// Changing or describing the order rather than adding to it: "remove the kelewele", "no pepper".
function isModification(text) {
    const t = normalize(text);
    return /\b(remove|take (out|off)|minus|delete|drop|change|instead|without|reduce|less|make (it|the|them|am)|no more|dont want)\b|^no\b/.test(t) ||
        /\b(pepper|spicy|spice|shito|sauce|salt|oil|onion|onions|ice|sugar|hot|warm|cold|well done)\b/.test(t);
}

function isQuestion(text) {
    const t = String(text || '').trim().toLowerCase();
    return /\?\s*$/.test(t) ||
        /^(how|what|whats|when|where|which|who|why|do|does|did|is|are|will|would you|could you|can you|have you|any)\b/.test(t);
}

// "can I get 2 jollof?" is an order even though it ends with "?".
function isRequest(text) {
    const t = String(text || '').trim().toLowerCase();
    return /^(can|could|may) i (get|have|order|buy)\b/.test(t) ||
        /^i('d| would)? ?(want|need|like|wan)\b/.test(t) ||
        /^(give|get|send|bring|add|lemme|let me (get|have))\b/.test(t) ||
        /^(abeg|pls|please|plz)\b/.test(t);
}

function isPriceQuestion(text) {
    return /\b(how much|price|prices|cost|costs|hw much)\b/i.test(String(text || ''));
}

function isAvailabilityQuestion(text) {
    return /\b(do|does) (you|u) (have|sell|get)\b|\bis there\b|\bhave you got\b|\bavailable\b/i.test(String(text || ''));
}

function isDeliveryFeeQuestion(text) {
    const t = String(text || '').toLowerCase();
    return /\bdelivery (fee|charge|cost|price)\b/.test(t) || (/\b(how much|cost|charge|fee)\b/.test(t) && /\bdeliver/.test(t));
}

function isGreeting(text) {
    return /^(hi+|hello+|hey+|helo|hy|start|good (morning|afternoon|evening)|morning|evening)( there)?[\s!.]*$/i.test(String(text || '').trim());
}

// The whole message must be a refusal, so "no pepper" is not one.
function isNegative(text) {
    const t = normalize(text);
    const phrase = '(no+|nope|nah|none|nothing|no thanks?|no thank you|cancel|forget it|never ?mind|i changed my mind|changed my mind|leave it|not now|sorry|for now|i dont want( it)?|dont want( it)?|thanks?|thank you|please|pls)';
    return new RegExp(`^(no+|nope|nah|none|nothing|cancel|forget it|never ?mind|i changed my mind|changed my mind|leave it|not now)( ${phrase})*$`).test(t);
}

function isAffirmative(text) {
    return /^(y|yes+|yeah+|yea+|yep+|yh|yup|sure|ok+|okay|okey|k|correct|right|fine|alright|cool|confirm(ed)?|go ahead|proceed|place it|place (the |my )?order|do it|perfect|great|good|exactly|of course|absolutely|👍|✅)\b/i
        .test(String(text || '').trim());
}

function isCancel(text) {
    return /\b(cancel|stop the order|dont want (it|again|anymore)|do not want)\b/i.test(normalize(text));
}

module.exports = {
    MAX_QTY,
    normalize,
    parseQuantity,
    findMenuMentions,
    isModification,
    isQuestion,
    isRequest,
    isPriceQuestion,
    isAvailabilityQuestion,
    isDeliveryFeeQuestion,
    isGreeting,
    isNegative,
    isAffirmative,
    isCancel,
};
