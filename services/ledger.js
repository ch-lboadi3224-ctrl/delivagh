// Bookkeeping: every paid order becomes a "sale" line in ledger_entries, so the
// owner's sales, expenses and profit add up without typing anything. Expenses
// come from owner mode ("I bought gas for 150") or the dashboard.
const supabase = require('./supabase');

/** Record a paid order as a sale, once. Never throws: bookkeeping must not break payments. */
async function recordSale(orderId) {
    try {
        const { data: order } = await supabase.from('orders')
            .select('id, business_name, total_amount, items')
            .eq('id', orderId).maybeSingle();
        if (!order || !(parseFloat(order.total_amount) > 0)) return { skipped: 'no order or amount' };
        const { data: existing } = await supabase.from('ledger_entries')
            .select('id').eq('kind', 'sale').eq('order_id', String(order.id)).limit(1);
        if (existing && existing.length) return { skipped: 'already recorded' };
        const { error } = await supabase.from('ledger_entries').insert({
            business_name: order.business_name, kind: 'sale', amount: parseFloat(order.total_amount),
            category: 'order', description: String(order.items || '').slice(0, 300), order_id: String(order.id), source: 'auto',
            entry_date: new Date().toISOString().slice(0, 10), // Ghana time = UTC
        });
        if (error) throw new Error(error.message);
        return { recorded: true };
    } catch (e) {
        console.error('[ledger] could not record sale for order', orderId, e.message);
        return { error: e.message };
    }
}

module.exports = { recordSale };
