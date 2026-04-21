require('dotenv').config();
const express = require('express');
const cors = require('cors');
const supabase = require('./services/supabase');
const { createClient } = require('@supabase/supabase-js');

const app = express();

// Must be before express.json() — Paystack webhook needs raw body
app.use('/payment/webhook', express.raw({ type: 'application/json' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cors({
    // Allow the dashboard to call our API even after moving Vercel accounts/domains.
    // This avoids broken notify buttons due to browser CORS blocking.
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-key']
}));

// Admin Supabase client — uses service role key, bypasses RLS
const adminSupabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Test Supabase connection
async function testDB() {
    const { data, error } = await supabase.from('businesses').select('*');
    if (error) {
        console.log('Supabase connection failed:', error.message);
    } else {
        console.log('Supabase connected successfully!');
    }
}
testDB();

// ── ADMIN MIDDLEWARE ──
function requireAdminKey(req, res, next) {
    if (req.headers['x-admin-key'] !== process.env.ADMIN_SECRET_KEY) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
}

// ── ADMIN ROUTES ──
app.post('/admin/approve', requireAdminKey, async (req, res) => {
    const { id, businessName, phone, botGreeting } = req.body;

    const { error: e1 } = await adminSupabase
        .from('businesses')
        .update({ status: 'active' })
        .eq('id', id);

    if (e1) return res.status(500).json({ error: e1.message });

    const { data: bizData } = await adminSupabase
        .from('businesses')
        .select('phone, bot_greeting')
        .eq('id', id)
        .single();

    const ownerPhone = bizData?.phone || phone || '';
    const description = bizData?.bot_greeting || botGreeting || '';

    const { error: e2 } = await adminSupabase
        .from('registered_businesses')
        .upsert(
            [{ business_name: businessName.trim(), description, owner_phone: ownerPhone }],
            { onConflict: 'business_name' }
        );

    if (e2) return res.status(500).json({ error: e2.message });

    res.json({ success: true });
});

app.post('/admin/suspend', requireAdminKey, async (req, res) => {
    const { id, businessName, newStatus, phone, botGreeting } = req.body;

    const { error: e1 } = await adminSupabase
        .from('businesses')
        .update({ status: newStatus })
        .eq('id', id);

    if (e1) return res.status(500).json({ error: e1.message });

    if (newStatus === 'suspended') {
        await adminSupabase
            .from('registered_businesses')
            .delete()
            .eq('business_name', businessName.trim());
    } else {
        const { data: bizData } = await adminSupabase
            .from('businesses')
            .select('phone, bot_greeting')
            .eq('id', id)
            .single();

        const ownerPhone = bizData?.phone || phone || '';
        const description = bizData?.bot_greeting || botGreeting || '';

        await adminSupabase
            .from('registered_businesses')
            .upsert(
                [{ business_name: businessName.trim(), description, owner_phone: ownerPhone }],
                { onConflict: 'business_name' }
            );
    }

    res.json({ success: true });
});

app.post('/admin/reject', requireAdminKey, async (req, res) => {
    const { id, businessName } = req.body;

    await adminSupabase
        .from('businesses')
        .update({ status: 'rejected' })
        .eq('id', id);

    await adminSupabase
        .from('registered_businesses')
        .delete()
        .eq('business_name', businessName.trim());

    res.json({ success: true });
});

app.post('/admin/update-bot-config', requireAdminKey, async (req, res) => {
    const { id, bot_name, bot_greeting, delivery_zones, min_order_amount, bot_type, business_context, bot_persona, bot_location, bot_special_instructions, bot_boundaries } = req.body;

    const { error } = await adminSupabase
        .from('businesses')
        .update({
            bot_name,
            bot_greeting,
            delivery_zones,
            min_order_amount: parseFloat(min_order_amount) || 0,
            bot_type,
            business_context,
            bot_persona,
            bot_location,
            bot_special_instructions,
            bot_boundaries
        })
        .eq('id', id);

    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true });
});

// ── DEBUG ROUTE ──
app.post('/debug/test-order', async (req, res) => {
    const { fromNumber, businessName } = req.body;

    const { data: sessionData } = await adminSupabase
        .from('customer_sessions')
        .select('*')
        .eq('customer_phone', fromNumber)
        .order('created_at', { ascending: false })
        .limit(1);

    const { data: history } = await adminSupabase
        .from('conversation_history')
        .select('*')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .order('created_at', { ascending: true })
        .limit(28);

    const { data: cartData } = await adminSupabase
        .from('carts')
        .select('*')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .limit(1);

    const { data: recentOrders } = await adminSupabase
        .from('orders')
        .select('id, created_at, status, items, total_amount, customer_name')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .order('created_at', { ascending: false })
        .limit(3);

    res.json({
        session: sessionData?.[0] || null,
        historyCount: history?.length || 0,
        lastFewMessages: (history || []).slice(-8).map(h => ({
            role: h.role,
            content: h.content.slice(0, 200)
        })),
        cart: cartData?.[0] || null,
        recentOrders: recentOrders || []
    });
});

// ── OTHER ROUTES ──
const whatsappRoutes = require('./routes/whatsapp');
app.use('/whatsapp', whatsappRoutes);

const paymentRoutes = require('./routes/payment');
app.use('/payment', paymentRoutes);

// Backward-compatible Meta webhook endpoints.
// Some deployments still point Meta to /webhook instead of /whatsapp/webhook.
const { dispatchMetaIncomingMessage, collectWhatsAppTextMessagesFromPayload } = require('./controllers/whatsappController');
const WEBHOOK_VERIFY_TOKEN = process.env.META_WEBHOOK_VERIFY_TOKEN || 'delivagh_webhook_token';

app.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === WEBHOOK_VERIFY_TOKEN) {
        console.log('Root webhook verified successfully!');
        return res.status(200).send(challenge);
    }
    console.log('Root webhook verification failed. Token mismatch.');
    return res.status(403).send('Forbidden');
});

app.post('/webhook', async (req, res) => {
    res.status(200).send('OK');
    try {
        const items = collectWhatsAppTextMessagesFromPayload(req.body);
        for (const item of items) {
            console.log('Root webhook meta message from ' + item.fromNumber + ': ' + item.incomingMsg);
            dispatchMetaIncomingMessage({
                fromNumber: item.fromNumber,
                incomingMsg: item.incomingMsg,
                messageId: item.messageId,
                timestampSec: item.timestampSec
            }).catch(e => {
                console.error('Root webhook message processing error:', e.message, e.stack);
            });
        }
    } catch (e) {
        console.error('Root webhook processing error:', e.message, e.stack);
    }
});

const { startAutomationScheduler } = require('./services/automationJobs');

app.get('/', (req, res) => {
    res.send('DelivaGH API is running!');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log('Server running on port ' + PORT);
    startAutomationScheduler(120000);
});