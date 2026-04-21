const supabase = require('./supabase');
const Groq = require('groq-sdk');
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// ── CORRECTION DETECTION ──
// Detects when a customer is correcting the bot and saves the pattern
async function detectAndSaveCorrection(incomingMsg, conversationHistory, businessName, fromNumber) {
    try {
        if (!conversationHistory || conversationHistory.length < 2) return;

        const lastAssistant = [...conversationHistory].reverse().find(h => h.role === 'assistant');
        const lastUser = [...conversationHistory].reverse().find(h => h.role === 'user');
        if (!lastAssistant || !lastUser) return;

        // Quick pre-filter — only run AI check if message looks like a correction
        const correctionSignals = [
            /i didn'?t/i, /no i/i, /that'?s not/i, /i said/i, /i meant/i,
            /not (a )?rating/i, /not that/i, /wrong/i, /i want/i, /actually/i,
            /no,?\s+i/i, /wait/i, /hold on/i
        ];
        const looksLikeCorrection = correctionSignals.some(r => r.test(incomingMsg));
        if (!looksLikeCorrection) return;

        // Use AI to confirm it's actually a correction and extract the learning
        const response = await groq.chat.completions.create({
            model: 'llama-3.3-70b-versatile',
            max_tokens: 200,
            messages: [
                {
                    role: 'system',
                    content: `You analyze WhatsApp bot conversations to detect when a customer is correcting a bot misunderstanding.

Bot's last message: "${lastAssistant.content.slice(0, 300)}"
Customer's correction: "${incomingMsg}"

If the customer IS correcting the bot, respond with ONLY this JSON (no markdown, no extra text):
{"is_correction":true,"trigger":"what the customer said that was misunderstood","correct_behavior":"what the bot should have done instead"}

If NOT a correction, respond with ONLY: {"is_correction":false}`
                },
                { role: 'user', content: incomingMsg }
            ]
        });

        const raw = response.choices[0].message.content.trim();
        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch {
            return;
        }

        if (!parsed.is_correction) return;

        // Check if this pattern already exists — increment counter instead of duplicating
        const { data: existing } = await supabase
            .from('bot_learnings')
            .select('id, times_seen')
            .eq('business_name', businessName)
            .eq('learning_type', 'correction')
            .eq('trigger_phrase', parsed.trigger)
            .limit(1);

        if (existing && existing.length > 0) {
            await supabase
                .from('bot_learnings')
                .update({ times_seen: (existing[0].times_seen || 1) + 1, updated_at: new Date().toISOString() })
                .eq('id', existing[0].id);
        } else {
            await supabase.from('bot_learnings').insert([{
                business_name: businessName,
                learning_type: 'correction',
                trigger_phrase: parsed.trigger,
                correct_behavior: parsed.correct_behavior,
                source_context: `Bot said: "${lastAssistant.content.slice(0, 200)}"\nCustomer corrected: "${incomingMsg}"`,
                status: 'pending'
            }]);
        }

        console.log(`[Learning] Correction detected for ${businessName}:`, parsed.trigger);
    } catch (e) {
        console.log('[Learning] detectAndSaveCorrection error:', e.message);
    }
}

// ── POPULAR ITEM TRACKING ──
// Called after a successful order is saved
async function trackPopularItem(businessName, items, customerName) {
    try {
        if (!items || !businessName) return;

        // items is a string like "1x Waakye - GHS 12.00, 1x Water - GHS 1.00"
        // Parse each item name
        const itemNames = String(items).split(',').map(i => {
            const match = i.match(/\d+x\s+(.+?)\s+-\s+GHS/);
            return match ? match[1].trim() : null;
        }).filter(Boolean);

        for (const itemName of itemNames) {
            const { data: existing } = await supabase
                .from('bot_learnings')
                .select('id, times_seen')
                .eq('business_name', businessName)
                .eq('learning_type', 'popular_item')
                .eq('trigger_phrase', itemName)
                .limit(1);

            if (existing && existing.length > 0) {
                await supabase
                    .from('bot_learnings')
                    .update({ times_seen: (existing[0].times_seen || 1) + 1, updated_at: new Date().toISOString() })
                    .eq('id', existing[0].id);
            } else {
                await supabase.from('bot_learnings').insert([{
                    business_name: businessName,
                    learning_type: 'popular_item',
                    trigger_phrase: itemName,
                    correct_behavior: `"${itemName}" is a popular item. Suggest it proactively to returning customers.`,
                    status: 'approved' // auto-approve popular items — no risk
                }]);
            }
        }
    } catch (e) {
        console.log('[Learning] trackPopularItem error:', e.message);
    }
}

// ── FREQUENT QUESTION TRACKING ──
// Detects questions customers ask repeatedly
async function trackFrequentQuestion(incomingMsg, businessName) {
    try {
        if (!incomingMsg || !businessName) return;

        // Only track if it looks like a question
        const isQuestion = /\?$/.test(incomingMsg.trim()) ||
            /^(do you|how (long|much|do)|is there|when|what|can i|are you|do you have)/i.test(incomingMsg.trim());
        if (!isQuestion) return;

        const normalizedQ = incomingMsg.trim().toLowerCase().slice(0, 120);

        const { data: existing } = await supabase
            .from('bot_learnings')
            .select('id, times_seen')
            .eq('business_name', businessName)
            .eq('learning_type', 'frequent_question')
            .eq('trigger_phrase', normalizedQ)
            .limit(1);

        if (existing && existing.length > 0) {
            await supabase
                .from('bot_learnings')
                .update({ times_seen: (existing[0].times_seen || 1) + 1, updated_at: new Date().toISOString() })
                .eq('id', existing[0].id);
        } else {
            await supabase.from('bot_learnings').insert([{
                business_name: businessName,
                learning_type: 'frequent_question',
                trigger_phrase: normalizedQ,
                correct_behavior: `This question is frequently asked: "${incomingMsg}". Make sure the bot answers it confidently.`,
                status: 'pending'
            }]);
        }
    } catch (e) {
        console.log('[Learning] trackFrequentQuestion error:', e.message);
    }
}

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
    detectAndSaveCorrection,
    trackPopularItem,
    trackFrequentQuestion,
    getApprovedLearnings
};