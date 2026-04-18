const supabase = require('./supabase');

async function resolveSessionBusinessName(customerPhone) {
    try {
        const { data } = await supabase
            .from('customer_sessions')
            .select('business_name')
            .eq('customer_phone', customerPhone)
            .order('updated_at', { ascending: false })
            .limit(1);
        const n = data?.[0]?.business_name;
        return n && String(n).trim() ? String(n).trim() : null;
    } catch {
        return null;
    }
}

/**
 * Best-effort insert; never throws (logs to console on failure).
 */
async function logWebhookInbound(row) {
    const payload = {
        source: row.source || 'meta',
        customer_phone: String(row.customer_phone || ''),
        message_id: row.message_id || null,
        body: String(row.body || '').slice(0, 4000),
        business_name: row.business_name || null,
        outcome: String(row.outcome || 'unknown'),
        skip_reason: row.skip_reason ? String(row.skip_reason).slice(0, 200) : null,
        reply_preview: row.reply_preview ? String(row.reply_preview).slice(0, 600) : null,
        error_message: row.error_message ? String(row.error_message).slice(0, 500) : null,
        meta_timestamp: row.meta_timestamp || null,
    };
    const { error } = await supabase.from('webhook_inbound_logs').insert([payload]);
    if (error) console.warn('[webhook_inbound_logs]', error.message);
}

module.exports = { logWebhookInbound, resolveSessionBusinessName };
