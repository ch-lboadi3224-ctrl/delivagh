const crypto = require('crypto');

/**
 * Express middleware that authorizes admin requests using a single shared secret.
 *
 * Reads the `x-admin-key` request header and compares it to
 * process.env.ADMIN_SECRET_KEY using a constant-time comparison
 * (crypto.timingSafeEqual). timingSafeEqual throws if the two buffers differ
 * in length, so we guard against that and treat any mismatch as unauthorized.
 *
 * On failure responds 401 with no detail about why.
 */
function requireAdmin(req, res, next) {
    const expected = process.env.ADMIN_SECRET_KEY || '';
    const provided = req.headers['x-admin-key'];

    if (typeof provided === 'string' && expected) {
        const providedBuf = Buffer.from(provided);
        const expectedBuf = Buffer.from(expected);
        if (
            providedBuf.length === expectedBuf.length &&
            crypto.timingSafeEqual(providedBuf, expectedBuf)
        ) {
            return next();
        }
    }

    console.log('Unauthorized admin access attempt from:', req.ip);
    return res.status(401).json({ error: 'Unauthorized' });
}

module.exports = requireAdmin;
