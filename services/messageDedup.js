const supabase = require('./supabase');

let lastCleanup = 0;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // throttle cleanup to every 5 minutes

/**
 * Delete processed_messages records older than 24 hours.
 * Throttled — only actually runs once every CLEANUP_INTERVAL_MS.
 */
async function cleanupOldRecords() {
    const now = Date.now();
    if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
    lastCleanup = now;

    try {
        const cutoff = new Date(now - 24 * 60 * 60 * 1000).toISOString();
        const { error } = await supabase
            .from('processed_messages')
            .delete()
            .lt('created_at', cutoff);
        if (error) console.warn('[dedup cleanup]', error.message);
    } catch (e) {
        console.warn('[dedup cleanup]', e.message);
    }
}

/**
 * Atomically check and mark a message ID as processed.
 * Returns true if the message is NEW (should be processed).
 * Returns false if the message was already processed (should be skipped).
 *
 * Uses INSERT … ON CONFLICT DO NOTHING. If the message_id already exists
 * in processed_messages, the insert is a no-op and we detect the duplicate
 * via the 23505 unique-violation error.
 */
async function checkAndMarkProcessed(messageId) {
    if (!messageId) return true; // no id → can't dedup, process it

    // Kick off cleanup (throttled internally)
    require('./runtime').background(cleanupOldRecords());

    try {
        const { error } = await supabase
            .from('processed_messages')
            .insert({ message_id: messageId });

        if (error) {
            // 23505 = unique_violation → already processed
            if (error.code === '23505') {
                console.log('[dedup] Skipping duplicate message:', messageId);
                return false;
            }
            // Unexpected error — log and let it through to avoid dropping messages
            console.warn('[dedup] Unexpected insert error:', error.code, error.message);
            return true;
        }

        // Insert succeeded → new message, proceed
        return true;
    } catch (e) {
        console.warn('[dedup] Exception during check:', e.message);
        return true; // fail open — process the message rather than drop it
    }
}

module.exports = { checkAndMarkProcessed };
