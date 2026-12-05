// One place that talks to the Claude API, so tests and the demo can swap in a
// fake. Uses the official SDK (works on Node and Cloudflare Workers).
const { Anthropic } = require('@anthropic-ai/sdk');

const MODEL = () => process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';

let client = null;
let override = null;

function isConfigured() {
    return !!(override || process.env.ANTHROPIC_API_KEY);
}

/** Tests and the demo can replace the API call: fn(params) -> Message-like object. */
function setClaudeCall(fn) {
    override = fn;
}

async function createMessage(params) {
    if (override) return override(params);
    if (!client) client = new Anthropic({ maxRetries: 2, timeout: 45000 });
    // Server-side fallback: if the model declines for a safety reason, the API
    // re-runs the same request on a suitable model instead of dropping the message.
    return client.beta.messages.create({
        ...params,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
    });
}

module.exports = { MODEL, isConfigured, setClaudeCall, createMessage };
