// Hooks that let the same code run on Heroku (Node) and Cloudflare Workers.
// On Workers, worker.js fills these in; on Node they stay empty and nothing changes.
const IS_WORKERS = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';

const pending = new Set();

const runtime = {
    IS_WORKERS,
    // Set by worker.js: hands an inbound WhatsApp message to the customer's queue.
    enqueueInbound: null,
    // Set by worker.js: keeps the Worker alive until a promise settles.
    waitUntil: null,

    // Run work that the response does not wait for. On Workers, work that is not
    // registered here may be cut off once the response is sent.
    background(promise) {
        const p = Promise.resolve(promise).catch(e => console.error('[background]', e && e.message));
        pending.add(p);
        p.finally(() => pending.delete(p));
        if (runtime.waitUntil) {
            try { runtime.waitUntil(p); } catch { /* outside a request: drained by the caller */ }
        }
        return p;
    },

    // Wait for all background work started so far.
    async drain() {
        while (pending.size) await Promise.allSettled([...pending]);
    },
};

module.exports = runtime;
