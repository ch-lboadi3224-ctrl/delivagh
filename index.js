require('./instrument');
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const supabase = require('./services/supabase');
const { createClient } = require('@supabase/supabase-js');
const whatsappRoutes = require('./routes/whatsapp');
const koraWebhookRoutes = require('./routes/koraWebhook');
const vendorApiRoutes = require('./routes/vendorApi');
const requireAdmin = require('./middleware/requireAdmin');
const requireVendor = require('./middleware/requireVendor');
const { startFeedbackScheduler } = require('./services/automationJobs');
const runtime = require('./services/runtime');

const app = express();
app.set('trust proxy', 1);

// ── RATE LIMITING ──
// Webhooks are left out: all WhatsApp traffic comes from a few Meta servers, so a
// per-IP limit would stop the bot for every customer at once. They are signed instead.
const SIGNED_WEBHOOKS = /^\/(whatsapp\/)?webhook(\/flow)?\/?$|^\/kora\/webhook\/?$|^\/payment\/webhook\/?$/;
const generalLimiter = rateLimit({
    skip: req => SIGNED_WEBHOOKS.test(req.path),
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

// The admin page polls every 30 seconds, so its reads get a bigger budget.
const adminReadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 600,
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
    'https://delivagh-web.delivagh2.workers.dev',  // Cloudflare test copy of the website
    'https://api.delivagh.app',  // Backend API domain (if frontend is hosted here)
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
// Keep the raw bytes: the WhatsApp webhook signature is computed over them
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true }));
app.use('/', whatsappRoutes);
app.use('/whatsapp', whatsappRoutes);
app.use('/kora', koraWebhookRoutes);
app.use('/api/vendor', vendorApiRoutes);

// Admin Supabase client — uses service role key, bypasses RLS
const adminSupabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Test Supabase connection
async function testDB() {
    const { error } = await supabase.from('businesses').select('id').limit(1);
    if (error) {
        console.log('Supabase connection failed:', error.message);
    } else {
        console.log('Supabase connected successfully!');
    }
}
// Workers does not allow network calls at load time.
if (!runtime.IS_WORKERS) testDB();

app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.META_WEBHOOK_VERIFY_TOKEN) {
    console.log('Webhook verified');
    res.status(200).send(challenge);
  } else {
    res.status(403).send('Forbidden');
  }
});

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

app.post('/api/menu/extract', requireVendor, (req, res) => {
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
        const cfAccountId = process.env.CF_ACCOUNT_ID;
        const cfApiToken = process.env.CF_API_TOKEN;
        if (!cfAccountId || !cfApiToken) {
            return res.status(503).json({ error: 'Menu extraction is not configured.' });
        }
        try {
            const cfResponse = await fetch(
                `https://api.cloudflare.com/client/v4/accounts/${cfAccountId}/ai/run/@cf/meta/llama-3.2-11b-vision-instruct`,
                {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${cfApiToken}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        messages: [
                            {
                                role: 'user',
                                content: [
                                    {
                                        type: 'image_url',
                                        image_url: {
                                            url: `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`
                                        }
                                    },
                                    {
                                        type: 'text',
                                        text: `Look at this menu image and extract all food/drink items. You MUST respond with ONLY a valid JSON array. No explanation, no markdown, no code blocks, just the raw JSON array starting with [ and ending with ]. Each object must have exactly these keys: "name" (string), "price" (number, digits only no currency symbols), "category" (string), "description" (string). Example format: [{"name":"Jollof Rice","price":15,"category":"Main","description":""},{"name":"Water","price":2,"category":"Drinks","description":""}]`
                                    }
                                ]
                            }
                        ],
                        max_tokens: 1024
                    })
                }
            );
            const cfData = await cfResponse.json();
            console.log('CF response:', JSON.stringify(cfData));
            if (!cfResponse.ok || cfData.error || cfData.success === false) {
                const errMsg = cfData?.errors?.[0]?.message || cfData?.error?.message || `HTTP ${cfResponse.status}`;
                console.error('Menu extract Cloudflare AI error:', errMsg);
                return res.status(502).json({ error: `Menu extraction failed: ${errMsg}` });
            }
            const resultData = cfData.result?.response;
            let items = [];

            if (Array.isArray(resultData)) {
              items = resultData;
            } else if (typeof resultData === 'string') {
              // Remove trailing punctuation and whitespace
              let cleaned = resultData.trim().replace(/\.*$/, '').trim();
              
              // Try direct parse first
              try {
                const parsed = JSON.parse(cleaned);
                if (Array.isArray(parsed)) {
                  items = parsed;
                }
              } catch {
                // Try extracting JSON array with regex
                const match = cleaned.match(/\[[\s\S]*\]/);
                if (match) {
                  try {
                    const parsed = JSON.parse(match[0]);
                    if (Array.isArray(parsed)) {
                      items = parsed;
                    }
                  } catch {
                    // Last resort: extract individual objects
                    const objMatches = cleaned.match(/\{[^{}]*\}/g) || [];
                    items = objMatches.map(obj => {
                      try { return JSON.parse(obj); } catch { return null; }
                    }).filter(Boolean);
                  }
                }
              }
              
              // Clean up any stringified objects
              items = items.map(item => {
                if (typeof item === 'string') {
                  try { return JSON.parse(item); } catch { return null; }
                }
                return item;
              }).filter(item => item !== null && typeof item === 'object');
            }

            if (!items.length) {
              return res.status(422).json({ error: 'No menu items found. Try a clearer scan.' });
            }

            console.log('Parsed items before normalize:', JSON.stringify(items));
            const normalizedItems = normalizeExtractedMenuItems(items);
            return res.json({ items: normalizedItems });
        } catch (apiErr) {
            const msg = String(apiErr.message || apiErr || 'API error');
            console.error('Menu extract Cloudflare AI error:', msg);
            return res.status(502).json({ error: `Menu extraction failed: ${msg}` });
        }
    });
});

// ── ADMIN ROUTES ──
const shopSetup = require('./services/shopSetup');
app.post('/admin/approve', adminLimiter, requireAdmin, async (req, res) => {
    const { id, businessName, phone, botGreeting } = req.body;
    if (!id || !businessName) return res.status(400).json({ error: 'Missing required fields' });

    const { data: bizData, error: e0 } = await adminSupabase
        .from('businesses').select('name, status, phone, owner_phone, bot_greeting, plan').eq('id', id).maybeSingle();
    if (e0) return res.status(500).json({ error: e0.message });
    if (!bizData) return res.status(404).json({ error: 'Shop not found' });

    // Opening hours first: a shop must not go live without them.
    try { await shopSetup.ensureSettings(bizData.name); }
    catch (e) { return res.status(500).json({ error: e.message }); }

    const { error: e1 } = await adminSupabase
        .from('businesses').update({ status: 'active', ...shopSetup.newShopFields(bizData) }).eq('id', id);
    if (e1) return res.status(500).json({ error: e1.message });

    const ownerPhone = bizData?.phone || phone || '';
    const description = bizData?.bot_greeting || botGreeting || '';

    const { error: e2 } = await adminSupabase
        .from('registered_businesses')
        .upsert([{ business_name: businessName.trim(), description, owner_phone: ownerPhone }], { onConflict: 'business_name' });
    if (e2) return res.status(500).json({ error: e2.message });

    // The shop picked a plan at sign-up: switch on that plan's modules now it is approved.
    if (bizData?.plan) {
        const { data: planRow } = await adminSupabase.from('plans').select('modules').eq('id', bizData.plan).maybeSingle();
        if (planRow?.modules) {
            const { error: e3 } = await adminSupabase.from('businesses').update({ modules: planRow.modules }).eq('id', id);
            if (e3) console.warn('[admin/approve] could not set plan modules:', e3.message);
        }
    }

    res.json({ success: true });
});

app.post('/admin/suspend', adminLimiter, requireAdmin, async (req, res) => {
    const { id, businessName, newStatus, phone, botGreeting } = req.body;
    if (!id || !businessName) return res.status(400).json({ error: 'Missing required fields' });
    if (!['active', 'suspended'].includes(newStatus)) return res.status(400).json({ error: 'newStatus must be active or suspended' });

    const { error: e1 } = await adminSupabase
        .from('businesses').update({ status: newStatus }).eq('id', id);
    if (e1) return res.status(500).json({ error: e1.message });

    if (newStatus === 'suspended') {
        const { error: e2 } = await adminSupabase.from('registered_businesses').delete().eq('business_name', businessName.trim());
        if (e2) return res.status(500).json({ error: e2.message });
    } else {
        const { data: bizData } = await adminSupabase
            .from('businesses').select('phone, bot_greeting').eq('id', id).single();
        const ownerPhone = bizData?.phone || phone || '';
        const description = bizData?.bot_greeting || botGreeting || '';
        const { error: e2 } = await adminSupabase.from('registered_businesses')
            .upsert([{ business_name: businessName.trim(), description, owner_phone: ownerPhone }], { onConflict: 'business_name' });
        if (e2) return res.status(500).json({ error: e2.message });
    }

    res.json({ success: true });
});

app.post('/admin/reject', adminLimiter, requireAdmin, async (req, res) => {
    const { id, businessName } = req.body;
    if (!id || !businessName) return res.status(400).json({ error: 'Missing required fields' });

    const { error: e1 } = await adminSupabase.from('businesses').update({ status: 'rejected' }).eq('id', id);
    if (e1) return res.status(500).json({ error: e1.message });
    const { error: e2 } = await adminSupabase.from('registered_businesses').delete().eq('business_name', businessName.trim());
    if (e2) return res.status(500).json({ error: e2.message });

    res.json({ success: true });
});

app.post('/admin/update-bot-config', adminLimiter, requireAdmin, async (req, res) => {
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

        const setupFields = shopSetup.newShopFields({ phone: phoneClean });
        let bizInsertError = null;
        let insertedBizRow = null;

        // Prefer requested key business_name; fallback to existing name column if needed.
        const preferredInsert = await adminSupabase
            .from('businesses')
            .insert([{ business_name: name, phone: phoneClean, status: 'active', user_id: authUserId, ...setupFields }])
            .select()
            .single();
        insertedBizRow = preferredInsert.data;
        bizInsertError = preferredInsert.error;

        if (bizInsertError && /business_name|column/i.test(String(bizInsertError.message || ''))) {
            const fallbackInsert = await adminSupabase
                .from('businesses')
                .insert([{ name, phone: phoneClean, status: 'active', user_id: authUserId, ...setupFields }])
                .select()
                .single();
            insertedBizRow = fallbackInsert.data;
            bizInsertError = fallbackInsert.error;
        }

        if (bizInsertError) throw new Error('businesses insert failed: ' + bizInsertError.message);
        businessInserted = true;
        await shopSetup.ensureSettings(name);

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
            await adminSupabase.from('businesses').delete().eq('name', name).catch(() => { });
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

// ── ADMIN DATA (replaces the admin page's direct Supabase reads with the public key) ──
app.get('/admin/overview', adminReadLimiter, requireAdmin, async (req, res) => {
    const [biz, ord, cust, bot] = await Promise.all([
        adminSupabase.from('businesses').select('*').order('created_at', { ascending: false }),
        adminSupabase.from('orders').select('*').order('created_at', { ascending: false }).limit(500),
        adminSupabase.from('customers').select('*').order('registered_at', { ascending: false }).limit(500),
        adminSupabase.from('bot_settings').select('*').eq('id', 1).maybeSingle(),
    ]);
    const failed = [biz, ord, cust].find(r => r.error);
    if (failed) return res.status(500).json({ error: failed.error.message });
    res.json({ businesses: biz.data || [], orders: ord.data || [], customers: cust.data || [], botSettings: bot.data || null });
});

app.get('/admin/webhook-logs', adminReadLimiter, requireAdmin, async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 250, 1), 500);
    let q = adminSupabase.from('webhook_inbound_logs').select('*').order('created_at', { ascending: false }).limit(limit);
    if (req.query.since) q = q.gt('created_at', String(req.query.since));
    const { data, error } = await q;
    if (error) return res.status(500).json({ error: error.message });
    res.json({ logs: data || [] });
});

app.get('/admin/db-health', adminReadLimiter, requireAdmin, async (req, res) => {
    const { error } = await adminSupabase.from('businesses').select('id').limit(1);
    res.status(error ? 503 : 200).json({ ok: !error });
});

// AI assistant overview for the admin console: plans, shop types and how many
// chats are waiting for each shop's owner.
app.get('/admin/assistant', adminReadLimiter, requireAdmin, async (req, res) => {
    const { INDUSTRIES } = require('./services/agent/industries');
    const [plans, waiting, usage] = await Promise.all([
        adminSupabase.from('plans').select('*').order('price_ghs', { ascending: true }),
        adminSupabase.from('conversations').select('business_name').eq('status', 'human').limit(1000),
        require('./services/planLimits').usageByShop().catch(e => { console.error('[admin] plan usage:', e.message); return null; }),
    ]);
    if (plans.error) return res.status(500).json({ error: plans.error.message });
    const waitingByShop = {};
    for (const c of waiting.data || []) waitingByShop[c.business_name] = (waitingByShop[c.business_name] || 0) + 1;
    res.json({
        plans: plans.data || [],
        industries: Object.entries(INDUSTRIES).map(([id, i]) => ({ id, label: i.label })),
        waitingByShop,
        usageByShop: usage, // each shop's plan month; null when it could not be counted
    });
});

// POST /admin/shop-assistant { business_name, plan?, ai_engine?, industry?, transaction_fee_pct? }
app.post('/admin/shop-assistant', adminLimiter, requireAdmin, async (req, res) => {
    const { INDUSTRIES } = require('./services/agent/industries');
    const name = String(req.body?.business_name || '').trim();
    if (!name) return res.status(400).json({ error: 'business_name is required' });
    const update = {};
    if (req.body.plan !== undefined) {
        const { data: plan } = await adminSupabase.from('plans').select('id, modules').eq('id', String(req.body.plan)).maybeSingle();
        if (!plan) return res.status(400).json({ error: 'Unknown plan' });
        update.plan = plan.id;
        update.modules = plan.modules;
    }
    if (req.body.ai_engine !== undefined) {
        if (!['legacy', 'agent'].includes(req.body.ai_engine)) return res.status(400).json({ error: 'ai_engine must be legacy or agent' });
        update.ai_engine = req.body.ai_engine;
    }
    if (req.body.industry !== undefined) {
        if (!INDUSTRIES[req.body.industry]) return res.status(400).json({ error: 'Unknown industry' });
        update.industry = req.body.industry;
    }
    if (req.body.transaction_fee_pct !== undefined) {
        const fee = Number(req.body.transaction_fee_pct);
        if (!Number.isFinite(fee) || fee < 0 || fee > 20) return res.status(400).json({ error: 'Fee must be between 0 and 20 percent' });
        update.transaction_fee_pct = fee;
    }
    if (!Object.keys(update).length) return res.status(400).json({ error: 'Nothing to change' });
    const { data, error } = await adminSupabase.from('businesses').update(update).eq('name', name).select('name');
    if (error) return res.status(500).json({ error: error.message });
    if (!data || !data.length) return res.status(404).json({ error: 'Shop not found' });
    res.json({ success: true, updated: Object.keys(update) });
});

// ── WEBSITE SWITCH: the admin can take the public site offline (admin, privacy
// and terms stay up). The site asks this on load; a failure leaves the site on.
let siteStatusCache = { at: 0, value: null };
async function readSiteStatus() {
    if (siteStatusCache.value && Date.now() - siteStatusCache.at < 15000) return siteStatusCache.value;
    const { data, error } = await adminSupabase.from('bot_settings').select('site_active, site_message').eq('id', 1).maybeSingle();
    if (error) throw new Error(error.message);
    const value = { site_active: data?.site_active !== false, message: data?.site_message || '' };
    siteStatusCache = { at: Date.now(), value };
    return value;
}

app.get('/api/public/site-status', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store');
        res.json(await readSiteStatus());
    } catch (e) {
        res.json({ site_active: true, message: '' });
    }
});

app.post('/admin/site-settings', adminLimiter, requireAdmin, async (req, res) => {
    const { site_active, site_message } = req.body || {};
    const { error } = await adminSupabase.from('bot_settings').upsert({
        id: 1,
        site_active: site_active !== false,
        site_message: String(site_message || '').slice(0, 500),
        updated_at: new Date().toISOString()
    }, { onConflict: 'id' });
    if (error) return res.status(500).json({ error: error.message });
    siteStatusCache = { at: 0, value: null };
    res.json({ success: true });
});

app.post('/admin/bot-settings', adminLimiter, requireAdmin, async (req, res) => {
    const { bot_active, offline_message } = req.body || {};
    const { error } = await adminSupabase.from('bot_settings').upsert({
        id: 1,
        bot_active: bot_active !== false,
        offline_message: String(offline_message || '').slice(0, 1000),
        updated_at: new Date().toISOString()
    }, { onConflict: 'id' });
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true });
});

app.post('/admin/commission', adminLimiter, requireAdmin, async (req, res) => {
    const { id, commission_type, commission_value } = req.body || {};
    if (!id) return res.status(400).json({ error: 'Missing id' });
    const type = ['percent', 'none'].includes(commission_type) ? commission_type : 'flat';
    const value = Math.max(parseFloat(commission_value) || 0, 0);
    const { error } = await adminSupabase.from('businesses').update({ commission_type: type, commission_value: value }).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true });
});

// ── SIGN-UP CHECK (public): is this business name or phone already used? ──
// Lets the sign-up form check without reading the businesses table from the browser.
app.get('/api/public/business-available', async (req, res) => {
    const name = String(req.query.name || '').trim();
    const phone = String(req.query.phone || '').trim();
    if (!name && !phone) return res.status(400).json({ error: 'name or phone required' });
    const [n, p] = await Promise.all([
        name ? adminSupabase.from('businesses').select('id').eq('name', name).limit(1) : { data: [] },
        phone ? adminSupabase.from('businesses').select('id').eq('phone', phone).limit(1) : { data: [] },
    ]);
    res.json({ nameTaken: !!(n.data && n.data.length), phoneTaken: !!(p.data && p.data.length) });
});

app.post('/admin/create-vendor', adminLimiter, requireAdmin, handleCreateVendor);
app.post('/api/admin/create-vendor', adminLimiter, requireAdmin, handleCreateVendor);

// ── SIGN-UPS WITH NO SHOP YET ──
// Logins whose owner has not confirmed their email or finished "Add your shop":
// they have no businesses row, so they never showed under Approvals.
const signups = require('./services/signups');
const signupRoute = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
};
app.get('/admin/signups', adminReadLimiter, requireAdmin, signupRoute(async () => ({ signups: await signups.listUnfinishedSignups() })));
app.post('/admin/signups/approve', adminLimiter, requireAdmin, signupRoute(req => signups.approveSignup(String(req.body?.userId || ''))));
app.post('/admin/signups/delete', adminLimiter, requireAdmin, signupRoute(req => signups.deleteSignup(String(req.body?.userId || ''))));

// ── SET-UP BOOKINGS (public form while sign-ups are closed) ──
// Mobile networks put many people behind one address, so the limit is not too tight.
const setupBookings = require('./services/setupBookings');
const bookingLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many bookings from this connection. Please message us on WhatsApp.' }
});
app.post('/api/public/setup-booking', bookingLimiter, async (req, res) => {
    try { res.json(await setupBookings.createBooking(req.body)); }
    catch (e) {
        if (!e.status) console.error('[setup-booking]', e.message);
        res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not save your booking.' });
    }
});
app.get('/admin/setup-bookings', adminReadLimiter, requireAdmin, signupRoute(async () => ({ bookings: await setupBookings.listBookings() })));
app.post('/admin/setup-bookings/done', adminLimiter, requireAdmin, signupRoute(req => setupBookings.finishBooking(String(req.body?.id || ''))));

// ── GET USER EMAILS ──
// Also used by the admin page to check the password at sign-in, and reloaded
// every 30 seconds, so it uses the read limit. Loads every page of logins
// (listUsers returns 50 a page by default).
app.get('/admin/user-emails', adminReadLimiter, requireAdmin, async (req, res) => {
    try {
        const users = await signups.allUsers();
        const userMap = {};
        for (const u of users) if (u.id && u.email) userMap[u.id] = u.email;
        return res.json({ userMap });
    } catch (err) {
        console.error('Error in /admin/user-emails:', err.message);
        return res.status(500).json({ error: err.message || 'Failed to fetch user emails' });
    }
});

// ── TOTALS OVER ALL ORDERS ──
// The overview only sends the latest 500 orders. Payouts and per-shop figures
// must count every order, so they are added up here, page by page.
app.get('/admin/totals', adminReadLimiter, requireAdmin, async (req, res) => {
    const PAGE = 1000;
    const byShop = {};
    const todayStart = new Date(); todayStart.setUTCHours(0, 0, 0, 0);
    let orderCount = 0;
    try {
        for (let from = 0; from < 1000000; from += PAGE) {
            const { data, error } = await adminSupabase.from('orders')
                .select('id, business_name, total_amount, payment_status, payment_method, status, created_at')
                .order('created_at', { ascending: true }).order('id', { ascending: true })
                .range(from, from + PAGE - 1);
            if (error) throw new Error(error.message);
            for (const o of data || []) {
                orderCount++;
                const t = byShop[o.business_name] || (byShop[o.business_name] = { orders: 0, today: 0, delivered: 0, waiting: 0, paid: 0, momo: 0, cash: 0, withAmount: 0, amountSum: 0 });
                const amount = parseFloat(o.total_amount) || 0;
                t.orders++;
                if (o.created_at && new Date(o.created_at) >= todayStart) t.today++;
                if (o.status === 'delivered') t.delivered++;
                if (o.status === 'pending') t.waiting++;
                if (amount) { t.withAmount++; t.amountSum += amount; }
                if (o.payment_status === 'paid') {
                    t.paid += amount;
                    if (o.payment_method === 'momo') t.momo += amount; else t.cash += amount;
                }
            }
            if (!data || data.length < PAGE) break;
        }
        const { count: customerCount } = await adminSupabase.from('customers').select('*', { count: 'exact', head: true });
        res.json({ orderCount, customerCount: customerCount ?? null, byShop });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ── SHOPS' OWN WHATSAPP NUMBERS (Embedded Signup) ──
// Never sends the access key or PIN, only what the admin page shows.
app.get('/admin/whatsapp-accounts', adminReadLimiter, requireAdmin, async (req, res) => {
    const { data, error } = await adminSupabase.from('whatsapp_accounts')
        .select('business_name, display_phone_number, verified_name, waba_id, phone_number_id, coexistence, status, connected_at, disconnected_at, last_error, updated_at');
    if (error) return res.status(500).json({ error: error.message });
    res.json({ accounts: data || [] });
});

// ── DEBUG ROUTE (restrict to admin key in production) ──


app.get('/', (req, res) => res.send('DelivaGH API is running!'));

// ── GLOBAL ERROR HANDLER ──
const Sentry = require("@sentry/node");

Sentry.setupExpressErrorHandler(app);

app.use((err, req, res, next) => {
    if (err.message === 'Not allowed by CORS') {
        return res.status(403).json({ error: 'CORS: origin not allowed' });
    }
    // Bad requests from the client (broken JSON, oversized body) are not server errors
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large' });
    console.error('Unhandled error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log('Server running on port ' + PORT);
    // On Workers a cron trigger runs the rating prompts instead (worker.js).
    if (!runtime.IS_WORKERS) startFeedbackScheduler();
});