const supabase = require('./supabase');
const { isGreeting } = require('./menuMatcher');

const SKIP_COMMENT = /^(skip|no|none|n\/a|na|nothing)$/i;

async function appendHistory(fromNumber, businessName, userMsg, assistantMsg) {
    if (!businessName) return;
    await supabase.from('conversation_history').insert([
        { customer_phone: fromNumber, business_name: businessName, role: 'user', content: userMsg },
        { customer_phone: fromNumber, business_name: businessName, role: 'assistant', content: assistantMsg }
    ]);
}

async function lastBotMessage(fromNumber) {
    const { data: recentHistory } = await supabase
        .from('conversation_history')
        .select('content, role')
        .eq('customer_phone', fromNumber)
        .order('created_at', { ascending: false })
        .limit(3);
    return (recentHistory || []).find(h => h.role === 'assistant')?.content || '';
}

/**
 * Handle post-delivery rating (1–5) and optional follow-up comment.
 * @returns {Promise<string|null>} Bot reply, or null to continue normal flow.
 */
async function tryProcessFeedbackMessage(incomingMsg, fromNumber, selectedBusiness) {
    const msg = (incomingMsg || '').trim();
    if (!msg) return null;

    // ── Optional comment after rating ──
    let commentQ = supabase
        .from('orders')
        .select('*')
        .eq('customer_phone', fromNumber)
        .eq('awaiting_feedback_comment', true);
    if (selectedBusiness) commentQ = commentQ.eq('business_name', selectedBusiness);
    const { data: commentRows } = await commentQ.order('created_at', { ascending: false }).limit(3);

    const commentOrder = (commentRows || []).find(o => !selectedBusiness || o.business_name === selectedBusiness) || commentRows?.[0];
    if (commentOrder) {
        // Only treat this as a comment if we just asked for one; otherwise stop waiting.
        if (!/Any notes for us next time/i.test(await lastBotMessage(fromNumber)) || isGreeting(msg) || /^menu$/i.test(msg)) {
            await supabase
                .from('orders')
                .update({ awaiting_feedback_comment: false })
                .eq('id', commentOrder.id);
            return null;
        }
        let reply;
        if (SKIP_COMMENT.test(msg)) {
            await supabase
                .from('orders')
                .update({ awaiting_feedback_comment: false })
                .eq('id', commentOrder.id);
            reply = 'Thank you! 🙏 We appreciate you — hope to serve you again soon.';
        } else {
            await supabase
                .from('orders')
                .update({ feedback_comment: msg, awaiting_feedback_comment: false })
                .eq('id', commentOrder.id);
            reply = 'Got it — we\'ve saved your note for the team. Thanks again! 🙏';
        }
        await supabase
            .from('customer_sessions')
            .update({ feedback_pending_order_id: null })
            .eq('customer_phone', fromNumber)
            .eq('business_name', commentOrder.business_name);
        await appendHistory(fromNumber, commentOrder.business_name, incomingMsg, reply);
        return reply;
    }

    // ── Single-digit rating (only when a feedback prompt was sent AND last bot message was asking for rating) ──
    if (!/^[1-5]$/.test(msg)) return null;

    // SMART CHECK: Only process as rating if last bot message was asking for rating
    const isAskingForRating = /rating from \*?1\*? to \*?5\*?|rate your (order|experience)|give us a rating/i.test(await lastBotMessage(fromNumber));
    
    // If last bot message wasn't asking for rating, this is NOT a rating - it's probably quantity or something else
    if (!isAskingForRating) return null;

    let rateQ = supabase
        .from('orders')
        .select('*')
        .eq('customer_phone', fromNumber)
        .eq('status', 'delivered')
        .not('feedback_prompt_sent_at', 'is', null)
        .is('rating', null);
    if (selectedBusiness) rateQ = rateQ.eq('business_name', selectedBusiness);
    const { data: rateRows } = await rateQ.order('feedback_prompt_sent_at', { ascending: false }).limit(5);

    const rateOrder = (rateRows || []).find(o => !selectedBusiness || o.business_name === selectedBusiness) || rateRows?.[0];
    if (!rateOrder) return null;

    const r = parseInt(msg, 10);
    await supabase
        .from('orders')
        .update({ rating: r, awaiting_feedback_comment: true })
        .eq('id', rateOrder.id);
    await supabase
        .from('customer_sessions')
        .update({ feedback_pending_order_id: rateOrder.id })
        .eq('customer_phone', fromNumber)
        .eq('business_name', rateOrder.business_name);

    const stars = r === 5 ? '⭐⭐⭐⭐⭐' : '⭐'.repeat(r) + (r < 5 ? ' (thanks for the honesty!)' : '');
    const reply =
        `Thanks for the *${r}/5*! ${stars}\n\n` +
        'Any notes for us next time? (e.g. *less pepper*, *no stew*, *no salad*) — or reply *skip*.';
    await appendHistory(fromNumber, rateOrder.business_name, incomingMsg, reply);
    return reply;
}

module.exports = { tryProcessFeedbackMessage };
