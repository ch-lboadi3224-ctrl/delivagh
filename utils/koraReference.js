// Kora payment references: DELIVAGH-<orderId>, DELIVAGH-LINK-<orderId>, plus a suffix on retries.
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * The order id inside a Kora reference. References look like DELIVAGH-<id>,
 * DELIVAGH-LINK-<id>, or either with a retry suffix (DELIVAGH-<id>-R<n>).
 */
function orderIdFromReference(reference) {
    const ref = String(reference || '');
    const m = ref.match(UUID_RE);
    if (m) return m[0].toLowerCase();
    // Non-UUID ids (old data): strip the known prefixes and any retry suffix.
    return ref.replace(/^DELIVAGH-(LINK-)?/, '').replace(/-R[0-9a-z]+$/i, '');
}

/**
 * Kora rejects a reference it has seen before, so a second attempt on the same
 * order gets a suffix. The first attempt keeps the plain reference.
 */
function koraReference(prefix, orderId, isRetry) {
    const base = prefix + orderId;
    return isRetry ? `${base}-R${Date.now().toString(36)}` : base;
}

module.exports = { orderIdFromReference, koraReference };
