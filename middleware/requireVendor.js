const { createClient } = require('@supabase/supabase-js');

// A lightweight Supabase client used only to validate access tokens.
// auth.getUser(jwt) verifies the token against Supabase Auth (GoTrue); this
// is not a new auth system — it simply checks the session token the dashboard
// already issues to logged-in vendors.
const authClient = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY
);

/**
 * Express middleware that authorizes a request as a logged-in vendor by
 * verifying the Supabase access token supplied in the Authorization header
 * (`Authorization: Bearer <access_token>`).
 *
 * On success attaches the resolved user to req.vendorUser and continues.
 * On any failure responds 401 with no detail.
 */
async function requireVendor(req, res, next) {
    try {
        const header = req.headers['authorization'] || '';
        const match = /^Bearer\s+(.+)$/i.exec(header);
        const token = match ? match[1].trim() : '';

        if (token) {
            const { data, error } = await authClient.auth.getUser(token);
            if (!error && data && data.user) {
                req.vendorUser = data.user;
                return next();
            }
        }
    } catch (e) {
        console.log('requireVendor verification error:', e.message);
    }

    console.log('Unauthorized vendor access attempt from:', req.ip);
    return res.status(401).json({ error: 'Unauthorized' });
}

module.exports = requireVendor;
