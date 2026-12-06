const supabase = require('./supabase');
const { sendWhatsApp } = require('./whatsappSend');
const { firstItemLabelFromOrderItems } = require('./orderHelpers');
const { getProfile } = require('./businessProfile');

const FEEDBACK_AFTER_MS = 30 * 60 * 1000;
const CART_ABANDON_MS = 12 * 60 * 60 * 1000;
const PAYMENT_NUDGE_MS = 24 * 60 * 60 * 1000;

function cartHasItems(items) {
    return Array.isArray(items) && items.length > 0;
}

async function runFeedbackPrompts() {
    const cutoff = new Date(Date.now() - FEEDBACK_AFTER_MS).toISOString();
    const { data: orders, error } = await supabase
        .from('orders')
        .select('id, customer_phone, business_name, items, delivered_at, feedback_prompt_sent_at')
        .eq('status', 'delivered')
        .is('feedback_prompt_sent_at', null)
        .not('delivered_at', 'is', null)
        .lte('delivered_at', cutoff)
        .limit(25);

    if (error || !orders?.length) return;

    for (const order of orders) {
        // Food: "How was the *Waakye*?"; other shops: "How was your order from *Shop*?"
        const profile = await getProfile(order.business_name);
        const subject = profile.type === 'food'
            ? `the *${firstItemLabelFromOrderItems(order.items)}*`
            : `your order from *${order.business_name}*`;
        const shortId = order.id.substring(0, 8).toUpperCase();
        const text =
            `DelivaGH: How was ${subject}? Give us a rating from *1* to *5*! (Order #${shortId})\n\n` +
            'Reply with a single number only.';

        // Marked as sent even if sending fails (e.g. outside WhatsApp's 24-hour window),
        // so one bad order is not retried forever. The update only succeeds while the
        // order is unclaimed, so two servers running this job never both send.
        const { data: claimed } = await supabase
            .from('orders')
            .update({ feedback_prompt_sent_at: new Date().toISOString() })
            .eq('id', order.id)
            .is('feedback_prompt_sent_at', null)
            .select('id');
        if (!claimed?.length) continue;

        try {
            await sendWhatsApp(order.customer_phone, text, { business: order.business_name });
        } catch (e) {
            console.log('[feedback] Could not send rating prompt for order', shortId, e.message);
            continue;
        }

        // The rating reply is only accepted when this question was the bot's last message.
        await supabase.from('conversation_history').insert({
            customer_phone: order.customer_phone,
            business_name: order.business_name,
            role: 'assistant',
            content: text
        });

        await supabase
            .from('customer_sessions')
            .update({ feedback_pending_order_id: order.id })
            .eq('customer_phone', order.customer_phone)
            .eq('business_name', order.business_name);
    }
}

async function runCartAbandonNudges() {
    const cutoff = new Date(Date.now() - CART_ABANDON_MS).toISOString();
    const { data: carts, error } = await supabase
        .from('carts')
        .select('id, customer_phone, business_name, items, updated_at, abandon_nudge_sent_at')
        .is('abandon_nudge_sent_at', null)
        .lte('updated_at', cutoff)
        .limit(25);

    if (error || !carts?.length) return;

    for (const cart of carts) {
        if (!cartHasItems(cart.items)) continue;

        const text =
            `DelivaGH: You left some items in your cart at *${cart.business_name}*. ` +
            'Still hungry? Reply *menu* or tell us what you\'d like to order. 🍽️';

        await sendWhatsApp(cart.customer_phone, text, { business: cart.business_name });
        await supabase
            .from('carts')
            .update({ abandon_nudge_sent_at: new Date().toISOString() })
            .eq('id', cart.id);
    }
}

async function runUnpaidPaymentNudges() {
    const cutoff = new Date(Date.now() - PAYMENT_NUDGE_MS).toISOString();
    const { data: orders, error } = await supabase
        .from('orders')
        .select('id, customer_phone, business_name, total_amount, created_at, payment_reminder_sent_at')
        .eq('payment_status', 'unpaid')
        .eq('payment_method', 'momo')
        .in('status', ['pending', 'confirmed', 'preparing', 'ready'])
        .is('payment_reminder_sent_at', null)
        .lte('created_at', cutoff)
        .limit(25);

    if (error || !orders?.length) return;

    for (const order of orders) {
        const shortId = order.id.substring(0, 8).toUpperCase();
        const amt = order.total_amount != null ? parseFloat(order.total_amount).toFixed(2) : '';
        const text =
            `DelivaGH: Your order #${shortId} at *${order.business_name}* is still unpaid` +
            (amt ? ` (GHS ${amt})` : '') +
            '. If you still want it, complete MoMo when you get the link from the vendor, or message them on WhatsApp. 🙏';

        await sendWhatsApp(order.customer_phone, text, { business: order.business_name });
        await supabase
            .from('orders')
            .update({ payment_reminder_sent_at: new Date().toISOString() })
            .eq('id', order.id);
    }
}

async function runAutomationTick() {
    try {
        await runFeedbackPrompts();
        await runCartAbandonNudges();
        await runUnpaidPaymentNudges();
    } catch (e) {
        console.log('automationJobs tick error:', e.message);
    }
}

// Only the rating prompts are switched on; the cart and payment nudges stay off.
function startFeedbackScheduler(intervalMs = 120000) {
    const timer = setInterval(() => {
        runFeedbackPrompts().catch(e => console.log('[feedback] tick error:', e.message));
        require('./agent/reminders').runAgentReminders().catch(e => console.log('[reminders] tick error:', e.message));
    }, intervalMs);
    timer.unref();
    return timer;
}

function startAutomationScheduler(intervalMs = 120000) {
    runAutomationTick();
    return setInterval(runAutomationTick, intervalMs);
}

module.exports = {
    runAutomationTick,
    startAutomationScheduler,
    startFeedbackScheduler,
    runFeedbackPrompts,
    runCartAbandonNudges,
    runUnpaidPaymentNudges
};
