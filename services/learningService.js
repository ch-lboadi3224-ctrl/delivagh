const supabase = require('./supabase');


// ── FETCH APPROVED LEARNINGS FOR AI PROMPT ──
async function getApprovedLearnings(businessName) {
    try {
        const { data } = await supabase
            .from('bot_learnings')
            .select('learning_type, trigger_phrase, correct_behavior, times_seen')
            .eq('business_name', businessName)
            .eq('status', 'approved')
            .order('times_seen', { ascending: false })
            .limit(20);

        if (!data || data.length === 0) return '';

        const corrections = data.filter(l => l.learning_type === 'correction');
        const popularItems = data.filter(l => l.learning_type === 'popular_item').slice(0, 5);
        const frequentQs = data.filter(l => l.learning_type === 'frequent_question').slice(0, 5);

        const lines = [];

        if (corrections.length > 0) {
            lines.push('KNOWN MISTAKES TO AVOID (learned from real customer corrections):');
            corrections.forEach(c => {
                lines.push(`- When customer says "${c.trigger_phrase}" → ${c.correct_behavior}`);
            });
        }

        if (popularItems.length > 0) {
            lines.push('\nPOPULAR ITEMS (ordered most by customers):');
            popularItems.forEach(p => {
                lines.push(`- ${p.trigger_phrase} (ordered ${p.times_seen}x)`);
            });
        }

        if (frequentQs.length > 0) {
            lines.push('\nFREQUENTLY ASKED QUESTIONS (answer these confidently):');
            frequentQs.forEach(q => {
                lines.push(`- "${q.trigger_phrase}"`);
            });
        }

        return lines.join('\n');
    } catch (e) {
        console.log('[Learning] getApprovedLearnings error:', e.message);
        return '';
    }
}

module.exports = {
    getApprovedLearnings
};