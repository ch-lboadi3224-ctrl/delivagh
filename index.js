require('./instrument');
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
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

// ── MENU EXTRACT (image / PDF → Gemini) ──
const MENU_EXTRACT_ALLOWED_MIMES = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/pdf'
]);

const menuExtractUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (MENU_EXTRACT_ALLOWED_MIMES.has(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type. Allowed types: JPEG, PNG, WEBP, PDF.'));
        }
    }
});

const MENU_PARSER_PROMPT = `You are a menu parser. Extract all menu items from this menu image or PDF.\nReturn ONLY a valid JSON array with no markdown, no explanation, just the raw JSON array.\nEach item should have: { "name": string, "price": number, "category": string, "description": string }\nIf you cannot determine a field, use empty string for text fields and 0 for price.`;

function stripAndParseJsonArray(text) {
    let s = String(text || '').trim();
    if (s.startsWith('```')) {
        s = s.replace(/^```(?:json)?\s*/i, '');
        const endFence = s.lastIndexOf('```');
        if (endFence !== -1) s = s.slice(0, endFence).trim();
    }
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.items)) return parsed.items;
    throw new Error('Response must be a JSON array of menu items');
}

function normalizeExtractedMenuItems(rows) {
    return rows.map((item) => {
        let priceNum = typeof item.price === 'number' && Number.isFinite(item.price) ? item.price : NaN;
        if (Number.isNaN(priceNum)) {
            const cleaned = String(item.price ?? '').replace(/[^0-9.]/g, '');
            priceNum = parseFloat(cleaned);
        }
        if (Number.isNaN(priceNum) || priceNum < 0) priceNum = 0;
        return {
            name: String(item.name ?? '').trim(),
            price: priceNum,
            category: String(item.category ?? '').trim(),
            description: String(item.description ?? '').trim()
        };
    });
}

app.post('/api/menu/extract', (req, res) => {
    menuExtractUpload.single('menuFile')(req, res, async (uploadErr) => {
        if (uploadErr) {
            if (uploadErr.code === 'LIMIT_FILE_SIZE') {
                return res.status(400).json({ error: 'File too large. Maximum size is 10MB.' });
            }
            return res.status(400).json({ error: uploadErr.message || 'Invalid file upload.' });
        }
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded. Use multipart field name menuFile (JPEG, PNG, WEBP, or PDF).' });
        }
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
            return res.status(503).json({ error: 'Menu extraction is not configured.' });
        }
        try {
            const response = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash-latest:generateContent?key=${encodeURIComponent(apiKey)}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{
                            parts: [
                                { text: MENU_PARSER_PROMPT },
                                {
                                    inline_data: {
                                        mime_type: req.file.mimetype,
                                        data: req.file.buffer.toString('base64')
                                    }
                                }
                            ]
                        }]
                    })
                }
            );
            const geminiData = await response.json();
            if (!response.ok || geminiData.error) {
                const errMsg = geminiData?.error?.message || `HTTP ${response.status}`;
                console.error('Menu extract Gemini REST error:', errMsg);
                return res.status(502).json({ error: `Menu extraction failed: ${errMsg}` });
            }
            const text = geminiData.candidates?.[0]?.content?.parts?.[0]?.text;
            if (text == null || text === '') {
                console.error('Menu extract: empty Gemini candidates', JSON.stringify(geminiData).slice(0, 800));
                return res.status(502).json({ error: 'Menu extraction failed: empty model response.' });
            }
            let rawArr;
            try {
                rawArr = stripAndParseJsonArray(text);
            } catch (parseErr) {
                console.error('Menu extract JSON parse failed:', parseErr.message, String(text).slice(0, 600));
                return res.status(422).json({ error: 'Could not parse menu items from the file. Try a clearer image or another PDF.' });
            }
            const items = normalizeExtractedMenuItems(rawArr);
            return res.json({ items });
        } catch (apiErr) {
            const msg = String(apiErr.message || apiErr || 'API error');
            console.error('Menu extract Gemini error:', msg);
            return res.status(502).json({ error: `Menu extraction failed: ${msg}` });
        }
    });
});

app.get('/api/gemini-models', async (req, res) => {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${process.env.GEMINI_API_KEY}`);
    const data = await r.json();
    res.json(data);
});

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
        password
    } = req.body || {};

    const name = String(businessName || '').trim();
    const owner = String(ownerName || '').trim();
    const emailClean = String(email || '').trim().toLowerCase();
    const phoneClean = String(phone || '').trim();
    const providedPassword = String(password || '').trim();
    const finalPassword = providedPassword || Math.random().toString(36).slice(-12) + 'A1!';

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
                owner_phone: phoneClean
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
                phone: phoneClean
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