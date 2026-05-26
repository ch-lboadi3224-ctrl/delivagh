const express = require('express');
const router = express.Router();
const { handleMetaMessage, dispatchMetaIncomingMessage, collectWhatsAppTextMessagesFromPayload, notifyCustomer, broadcastMessage, updateSettings, resyncBusinesses } = require('../controllers/whatsappController');

const WEBHOOK_VERIFY_TOKEN = process.env.META_WEBHOOK_VERIFY_TOKEN || 'delivagh_webhook_token';

// ── META WEBHOOK VERIFICATION ──
// Meta calls this GET endpoint when you set up the webhook in the dashboard
router.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === WEBHOOK_VERIFY_TOKEN) {
        console.log('Webhook verified successfully!');
        res.status(200).send(challenge);
    } else {
        console.log('Webhook verification failed. Token mismatch.');
        res.status(403).send('Forbidden');
    }
});

// ── META WEBHOOK - RECEIVE MESSAGES ──
router.post('/webhook', express.json(), async (req, res) => {
    // Always respond 200 immediately so Meta doesn't retry
    res.status(200).send('OK');

    try {
        const items = await collectWhatsAppTextMessagesFromPayload(req.body);
        for (const item of items) {
            console.log('Meta message from ' + item.fromNumber + ': ' + (item.type === 'image' ? '[Image]' : item.incomingMsg));
            dispatchMetaIncomingMessage({
                fromNumber: item.fromNumber,
                incomingMsg: item.incomingMsg,
                messageId: item.messageId,
                timestampSec: item.timestampSec,
                type: item.type,
                mediaId: item.mediaId,
                flowRegister: item.type === 'flow_register'
            }).catch(e => {
                console.error('Webhook message processing error:', e.message, e.stack);
            });
        }
    } catch (e) {
        console.error('Webhook processing error:', e.message, e.stack);
    }
});

// Simple health check for deployments (useful after moving Railway accounts).
router.get('/health', async (_req, res) => {
    res.json({
        ok: true,
        meta: {
            META_PHONE_NUMBER_ID_configured: !!process.env.META_PHONE_NUMBER_ID,
            META_ACCESS_TOKEN_configured: !!process.env.META_ACCESS_TOKEN
        }
    });
});

// ── WHATSAPP FLOW WEBHOOK ──
// Meta calls this endpoint for Flow data exchange (ping, INIT, data_exchange)
router.post('/webhook/flow', express.json(), async (req, res) => {
    try {
        const body = req.body;
        console.log('[flow-webhook] Received:', JSON.stringify(body));

        // Handle ping (Meta health check)
        if (body.action === 'ping') {
            return res.json({ data: { status: 'active' } });
        }

        // Handle data_exchange or INIT — extract registration data
        if (body.action === 'data_exchange' || body.action === 'INIT') {
            const screen = body.screen || body.data?.screen;
            const payload = body.data || body.payload || body;

            if (screen === 'REGISTER' || body.action === 'INIT') {
                const name = payload.name || payload.full_name || '';
                const email = payload.email || '';

                if (name) {
                    // Respond with success screen
                    return res.json({
                        screen: 'SUCCESS',
                        data: {
                            message: `Welcome, ${name.split(' ')[0]}! Your account has been created.`
                        }
                    });
                }
            }

            // Default: return active status
            return res.json({ data: { status: 'active' } });
        }

        // Unknown action — respond with active status
        res.json({ data: { status: 'active' } });
    } catch (e) {
        console.error('[flow-webhook] Error:', e.message);
        res.status(500).json({ error: 'Internal server error' });
    }
});
router.post('/notify', notifyCustomer);
router.post('/broadcast', broadcastMessage);
router.post('/settings', updateSettings);
router.post('/resync-businesses', resyncBusinesses);

// Keep /baileys route for backward compat just in case
router.post('/baileys', async (req, res) => {
    const { handleMetaMessage } = require('../controllers/whatsappController');
    const fromNumber = req.body.From;
    const incomingMsg = req.body.Body;
    try {
        const reply = await handleMetaMessage(fromNumber, incomingMsg, true);
        res.json({ reply });
    } catch (e) {
        console.error('Baileys route error:', e.message, e.stack);
        res.json({ reply: 'Sorry, something went wrong.' });
    }
});

module.exports = router;