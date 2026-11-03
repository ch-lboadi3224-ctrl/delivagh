/** First line item name from stored order items string (e.g. "2x Jollof - GHS 35"). */
function firstItemLabelFromOrderItems(itemsStr) {
    const m = (itemsStr || '').match(/(\d+)x\s+([^,\n]+)/);
    if (!m) return 'your order';
    const name = m[2].trim().replace(/\s*-\s*GHS.*/i, '').trim();
    return name || 'your order';
}

module.exports = { firstItemLabelFromOrderItems };
