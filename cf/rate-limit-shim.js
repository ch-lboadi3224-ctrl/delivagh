// On Workers, express-rate-limit is replaced by this file (see wrangler.jsonc "alias"):
// its memory store starts a timer at load time, which Workers does not allow.
// Same options, fixed window, counted per Worker instance.
module.exports = function rateLimit(opts = {}) {
    const windowMs = opts.windowMs || 60 * 1000;
    const max = opts.max || opts.limit || 5;
    const hits = new Map();
    return (req, res, next) => {
        if (opts.skip && opts.skip(req, res)) return next();
        const key = req.headers['cf-connecting-ip'] || req.ip || 'unknown';
        const now = Date.now();
        let h = hits.get(key);
        if (!h || now >= h.reset) {
            if (hits.size > 10000) hits.clear();
            h = { count: 0, reset: now + windowMs };
            hits.set(key, h);
        }
        if (++h.count > max) {
            res.status(opts.statusCode || 429);
            const msg = opts.message || 'Too many requests, please try again later.';
            return typeof msg === 'object' ? res.json(msg) : res.send(msg);
        }
        next();
    };
};
