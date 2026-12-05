// Dashboard API for logged-in vendors. Every route is scoped to the businesses
// the vendor owns (businesses.user_id = their Supabase user id), so sensitive
// writes like "mark paid" and order status never come straight from the browser.
const express = require('express');
const supabase = require('../services/supabase');
const requireVendor = require('../middleware/requireVendor');
const { recordSale } = require('../services/ledger');
const { ORDER_STATUSES, getVendorBusinessNames, getOwnedOrder, sendOrderStatusNotice } = require('../services/orderNotices');

const router = express.Router();
router.use(requireVendor);

// GET /api/vendor/orders?limit=100 — the vendor's latest orders
router.get('/orders', async (req, res) => {
    const names = await getVendorBusinessNames(req.vendorUser.id);
    if (!names.length) return res.json({ orders: [] });
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
    const { data, error } = await supabase
        .from('orders')
        .select('*')
        .in('business_name', names)
        .order('created_at', { ascending: false })
        .limit(limit);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ orders: data || [] });
});

// POST /api/vendor/orders/:id/status { status } — change status and tell the customer
router.post('/orders/:id/status', async (req, res) => {
    const status = String(req.body?.status || '');
    if (!ORDER_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    const order = await getOwnedOrder(req.vendorUser.id, req.params.id, 'id, business_name, status');
    if (!order) return res.status(403).json({ error: 'Forbidden' });

    const { error } = await supabase.from('orders').update({ status }).eq('id', order.id);
    if (error) return res.status(500).json({ error: error.message });

    const notice = await sendOrderStatusNotice(order.id, status);
    res.json({ success: true, notified: !!notice.success, notifyError: notice.success ? undefined : notice.error });
});

// POST /api/vendor/orders/:id/paid — record cash/MoMo received and tell the customer
router.post('/orders/:id/paid', async (req, res) => {
    const order = await getOwnedOrder(req.vendorUser.id, req.params.id, 'id, business_name, payment_status');
    if (!order) return res.status(403).json({ error: 'Forbidden' });
    if (order.payment_status === 'paid') return res.json({ success: true, alreadyPaid: true });

    const { error } = await supabase
        .from('orders')
        .update({ payment_status: 'paid', paid_at: new Date().toISOString() })
        .eq('id', order.id);
    if (error) return res.status(500).json({ error: error.message });

    await recordSale(order.id);
    const notice = await sendOrderStatusNotice(order.id, 'paid');
    res.json({ success: true, notified: !!notice.success, notifyError: notice.success ? undefined : notice.error });
});


// Chats, bookings, FAQs, money and assistant settings
router.use(require('./vendorAssistant'));

module.exports = router;
