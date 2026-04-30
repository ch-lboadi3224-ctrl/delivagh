require('./instrument');
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const supabase = require('./services/supabase');
const { createClient } = require('@supabase/supabase-js');

const app = express();

// ── RATE LIMITING ──
const generalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 200,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again later.' }
});

const adminLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 50,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many admin requests.' }
});

const webhookLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
});

app.use(generalLimiter);

// ── CORS ──
const ALLOWED_ORIGINS = [
    'https://delivagh-dashboard.vercel.app',
    'https://delivagh-dashboard-pi.vercel.app',
    'https://delivagh.app',
    'https://www.delivagh.app',
    'http://localhost:5173',
    'http://localhost:5174'
];

app.use(cors({
    origin: function (origin, callback) {
        // Allow requests with no origin (mobile apps, curl, Postman, webhook calls)
        if (!origin) return callback(null, true);
        if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
        console.log('CORS blocked origin:', origin);
        return callback(new Error('Not allowed by CORS'));
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-key']
}));

// Must be before express.json() — Paystack webhook needs raw body
app.use('/payment/webhook', express.raw({ type: 'application/json' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Admin Supabase client — uses service role key, bypasses RLS
const adminSupabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Test Supabase connection
async function testDB() {
    const { data, error } = await supabase.from('businesses').select('id').limit(1);
    if (error) {
        console.log('Supabase connection failed:', error.message);
    } else {
        console.log('Supabase connected successfully!');
    }
}
testDB();

// ── ADMIN MIDDLEWARE ──
function requireAdminKey(req, res, next) {
    const key = req.headers['x-admin-key'];
    if (!key || key !== process.env.ADMIN_SECRET_KEY) {
        console.log('Unauthorized admin access attempt from:', req.ip);
        return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
}

// ── ADMIN ROUTES ──
app.post('/admin/approve', adminLimiter, requireAdminKey, async (req, res) => {
    const { id, businessName, phone, botGreeting } = req.body;
    if (!id || !businessName) return res.status(400).json({ error: 'Missing required fields' });

    const { error: e1 } = await adminSupabase
        .from('businesses').update({ status: 'active' }).eq('id', id);
    if (e1) return res.status(500).json({ error: e1.message });

    const { data: bizData } = await adminSupabase
        .from('businesses').select('phone, bot_greeting').eq('id', id).single();

    const ownerPhone = bizData?.phone || phone || '';
    const description = bizData?.bot_greeting || botGreeting || '';

    const { error: e2 } = await adminSupabase
        .from('registered_businesses')
        .upsert([{ business_name: businessName.trim(), description, owner_phone: ownerPhone }], { onConflict: 'business_name' });
    if (e2) return res.status(500).json({ error: e2.message });

    res.json({ success: true });
});

app.post('/admin/suspend', adminLimiter, requireAdminKey, async (req, res) => {
    const { id, businessName, newStatus, phone, botGreeting } = req.body;
    if (!id || !businessName) return res.status(400).json({ error: 'Missing required fields' });

    const { error: e1 } = await adminSupabase
        .from('businesses').update({ status: newStatus }).eq('id', id);
    if (e1) return res.status(500).json({ error: e1.message });

    if (newStatus === 'suspended') {
        await adminSupabase.from('registered_businesses').delete().eq('business_name', businessName.trim());
    } else {
        const { data: bizData } = await adminSupabase
            .from('businesses').select('phone, bot_greeting').eq('id', id).single();
        const ownerPhone = bizData?.phone || phone || '';
        const description = bizData?.bot_greeting || botGreeting || '';
        await adminSupabase.from('registered_businesses')
            .upsert([{ business_name: businessName.trim(), description, owner_phone: ownerPhone }], { onConflict: 'business_name' });
    }

    res.json({ success: true });
});

app.post('/admin/reject', adminLimiter, requireAdminKey, async (req, res) => {
    const { id, businessName } = req.body;
    if (!id || !businessName) return res.status(400).json({ error: 'Missing required fields' });

    await adminSupabase.from('businesses').update({ status: 'rejected' }).eq('id', id);
    await adminSupabase.from('registered_businesses').delete().eq('business_name', businessName.trim());

    res.json({ success: true });
});

app.post('/admin/update-bot-config', adminLimiter, requireAdminKey, async (req, res) => {
    const { id, bot_name, bot_greeting, delivery_zones, min_order_amount, bot_type, business_context, bot_persona, bot_location, bot_special_instructions, bot_boundaries } = req.body;
    if (!id) return res.status(400).json({ error: 'Missing id' });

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

async function handleCreateVendor(req, res) {
    const {
        businessName,
        ownerName,
        email,
        phone,
        password,
        commissionRate
    } = req.body || {};

    const name = String(businessName || '').trim();
    const owner = String(ownerName || '').trim();
    const emailClean = String(email || '').trim().toLowerCase();
    const phoneClean = String(phone || '').trim();
    const providedPassword = String(password || '').trim();
    const finalPassword = providedPassword || Math.random().toString(36).slice(-12) + 'A1!';
    const commission = Number.isFinite(Number(commissionRate)) ? parseFloat(commissionRate) : 1.00;

    if (!name || !owner || !emailClean || !phoneClean) {
        return res.status(400).json({ error: 'businessName, ownerName, email, and phone are required.' });
    }
    if (finalPassword.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    }

    let authUserId = null;
    let registeredInserted = false;
    let businessInserted = false;

    try {
        const { data: authData, error: authError } = await adminSupabase.auth.admin.createUser({
            email: emailClean,
            password: finalPassword,
            email_confirm: true,
            user_metadata: {
                role: 'vendor',
                business_name: name,
                owner_name: owner
            }
        });

        if (authError) {
            const msg = String(authError.message || '');
            if (/already|exists|registered|duplicate/i.test(msg)) {
                return res.status(409).json({ error: 'A user with this email already exists.' });
            }
            return res.status(500).json({ error: msg || 'Failed to create auth user.' });
        }

        authUserId = authData?.user?.id || null;

        const { error: rbError } = await adminSupabase
            .from('registered_businesses')
            .insert([{
                business_name: name,
                owner_name: owner,
                email: emailClean,
                phone: phoneClean,
                status: 'active',
                commission: commission,
                joined_at: new Date().toISOString()
            }]);

        if (rbError) throw new Error('registered_businesses insert failed: ' + rbError.message);
        registeredInserted = true;

        let bizInsertError = null;
        let insertedBizRow = null;

        // Prefer requested key business_name; fallback to existing name column if needed.
        const preferredInsert = await adminSupabase
            .from('businesses')
            .insert([{ business_name: name, phone: phoneClean, status: 'active' }])
            .select()
            .single();
        insertedBizRow = preferredInsert.data;
        bizInsertError = preferredInsert.error;

        if (bizInsertError && /business_name|column/i.test(String(bizInsertError.message || ''))) {
            const fallbackInsert = await adminSupabase
                .from('businesses')
                .insert([{ name, phone: phoneClean, status: 'active' }])
                .select()
                .single();
            insertedBizRow = fallbackInsert.data;
            bizInsertError = fallbackInsert.error;
        }

        if (bizInsertError) throw new Error('businesses insert failed: ' + bizInsertError.message);
        businessInserted = true;

        return res.json({
            success: true,
            user: {
                id: authData?.user?.id,
                email: authData?.user?.email
            },
            business: insertedBizRow || { business_name: name, phone: phoneClean, status: 'active' },
            registered_business: {
                business_name: name,
                owner_name: owner,
                email: emailClean,
                phone: phoneClean,
                commission
            }
        });
    } catch (e) {
        if (businessInserted) {
            await adminSupabase.from('businesses').delete().or(`business_name.eq.${name},name.eq.${name}`).catch(() => { });
        }
        if (registeredInserted) {
            await adminSupabase.from('registered_businesses').delete().eq('business_name', name).catch(() => { });
        }
        if (authUserId) {
            await adminSupabase.auth.admin.deleteUser(authUserId).catch(() => { });
        }
        return res.status(500).json({ error: e.message || 'Vendor creation failed.' });
    }
}

app.post('/admin/create-vendor', adminLimiter, requireAdminKey, handleCreateVendor);
app.post('/api/admin/create-vendor', adminLimiter, requireAdminKey, handleCreateVendor);

// ── DEBUG ROUTE (restrict to admin key in production) ──
app.post('/debug/test-order', requireAdminKey, async (req, res) => {
    const { fromNumber, businessName } = req.body;

    const { data: sessionData } = await adminSupabase
        .from('customer_sessions').select('*')
        .eq('customer_phone', fromNumber)
        .order('created_at', { ascending: false }).limit(1);

    const { data: history } = await adminSupabase
        .from('conversation_history').select('*')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .order('created_at', { ascending: true }).limit(28);

    const { data: cartData } = await adminSupabase
        .from('carts').select('*')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName).limit(1);

    const { data: recentOrders } = await adminSupabase
        .from('orders')
        .select('id, created_at, status, items, total_amount, customer_name')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .order('created_at', { ascending: false }).limit(3);

    res.json({
        session: sessionData?.[0] || null,
        historyCount: history?.length || 0,
        lastFewMessages: (history || []).slice(-8).map(h => ({ role: h.role, content: h.content.slice(0, 200) })),
        cart: cartData?.[0] || null,
        recentOrders: recentOrders || []
    });
});

// ── OTHER ROUTES ──
const whatsappRoutes = require('./routes/whatsapp');
app.use('/whatsapp', whatsappRoutes);

const paymentRoutes = require('./routes/payment');
app.use('/payment', paymentRoutes);

// Backward-compatible Meta webhook endpoints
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

app.post('/webhook', webhookLimiter, async (req, res) => {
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
            }).catch(e => console.error('Root webhook message processing error:', e.message, e.stack));
        }
    } catch (e) {
        console.error('Root webhook processing error:', e.message, e.stack);
    }
});

const { startAutomationScheduler } = require('./services/automationJobs');

app.get('/', (req, res) => res.send('DelivaGH API is running!'));

// ── GLOBAL ERROR HANDLER ──
const Sentry = require("@sentry/node");

Sentry.setupExpressErrorHandler(app);

app.use((err, req, res, next) => {
    if (err.message === 'Not allowed by CORS') {
        return res.status(403).json({ error: 'CORS: origin not allowed' });
    }
    console.error('Unhandled error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log('Server running on port ' + PORT);
    startAutomationScheduler(120000);
});