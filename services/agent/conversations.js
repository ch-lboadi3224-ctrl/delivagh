// Chats kept permanently for the dashboard (conversations + messages tables),
// and whether the bot or a person is answering each one.
const supabase = require('../supabase');

async function getConversation(businessName, customerPhone, customerName = null) {
    const { data } = await supabase
        .from('conversations')
        .select('*')
        .eq('business_name', businessName)
        .eq('customer_phone', customerPhone)
        .maybeSingle();
    if (data) return data;
    const { data: created, error } = await supabase
        .from('conversations')
        .upsert({ business_name: businessName, customer_phone: customerPhone, customer_name: customerName, status: 'bot' },
            { onConflict: 'business_name,customer_phone' })
        .select()
        .single();
    if (error) {
        console.error('[conversations] create failed:', error.message);
        return { id: null, business_name: businessName, customer_phone: customerPhone, status: 'bot' };
    }
    return created;
}

async function logMessage(conversation, { direction, sender, body, meta = null }) {
    if (!conversation) return;
    const now = new Date().toISOString();
    const { error } = await supabase.from('messages').insert({
        conversation_id: conversation.id,
        business_name: conversation.business_name,
        customer_phone: conversation.customer_phone,
        direction,
        sender,
        body: body == null ? null : String(body).slice(0, 4000),
        meta,
    });
    if (error) console.error('[conversations] log failed:', error.message);
    if (conversation.id) {
        await supabase.from('conversations').update({ last_message_at: now }).eq('id', conversation.id);
    }
}

async function setStatus(conversation, status, reason = null) {
    if (!conversation?.id) return;
    const fields = {
        status,
        handoff_reason: status === 'human' ? reason : null,
        human_since: status === 'human' ? new Date().toISOString() : null,
        bot_resumed_at: null,
    };
    Object.assign(conversation, fields);
    await supabase.from('conversations').update(fields).eq('id', conversation.id);
}

/** The owner has answered: the chat is theirs, and the assistant goes quiet if it had stepped back in. */
async function ownerAnswers(conversation, reason) {
    if (conversation.status === 'human' && !conversation.bot_resumed_at) return;
    await setStatus(conversation, 'human', conversation.handoff_reason || reason);
}

/** The last `limit` messages, oldest first. */
async function recentMessages(conversation, limit = 20) {
    if (!conversation?.id) return [];
    const { data } = await supabase
        .from('messages')
        .select('direction, sender, body, created_at')
        .eq('conversation_id', conversation.id)
        .order('created_at', { ascending: false })
        .limit(limit);
    return (data || []).reverse();
}

module.exports = { getConversation, logMessage, setStatus, ownerAnswers, recentMessages };
