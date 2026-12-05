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

// Token usage of recent calls (input, cache reads and writes, output), for cost
// tracking in logs and the demo. Kept small.
const usageLog = [];

async function createMessage(params) {
    if (override) return override(params);
    if (!client) client = new Anthropic({ maxRetries: 2, timeout: 45000 });
    const response = await callApi(params);
    const u = response.usage || {};
    usageLog.push({ at: Date.now(), model: response.model, stop: response.stop_reason, input: u.input_tokens || 0, cache_read: u.cache_read_input_tokens || 0, cache_write: u.cache_creation_input_tokens || 0, output: u.output_tokens || 0 });
    if (usageLog.length > 500) usageLog.shift();
    console.log('[claude] usage', JSON.stringify(usageLog[usageLog.length - 1]));
    return response;
}

function callApi(params) {
    // Server-side fallback: if the model declines for a safety reason, the API
    // re-runs the same request on a suitable model instead of dropping the message.
    return client.beta.messages.create({
        ...params,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
    });
}

module.exports = { MODEL, isConfigured, setClaudeCall, createMessage, usageLog };
