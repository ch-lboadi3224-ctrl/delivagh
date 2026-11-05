// On Workers, @sentry/node is replaced by this file (see wrangler.jsonc "alias").
// Sentry itself is configured in worker.js with @sentry/cloudflare.
const Sentry = require('@sentry/cloudflare');

module.exports = {
    init() {},
    captureException: (e) => Sentry.captureException(e),
    setupExpressErrorHandler(app) {
        app.use((err, req, res, next) => {
            if (err && err.message !== 'Not allowed by CORS') Sentry.captureException(err);
            next(err);
        });
    },
};
