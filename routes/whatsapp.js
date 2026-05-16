const express = require('express');
const router = express.Router();
const { handleMetaMessage, dispatchMetaIncomingMessage, collectWhatsAppTextMessagesFromPayload, notifyCustomer, broadcastMessage, updateSettings, resyncBusinesses } = require('../controllers/whatsappController');

// ── WEBHOOK DEDUPLICATION ──
// Meta sends the same message up to 3x. Deduplicate by message ID.
const processedMessageIds = new Set();
const MESSAGE_ID_TTL_MS = 30000; // 30 seconds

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
            // ── DEDUP CHECK ──
            if (item.messageId) {
                if (processedMessageIds.has(item.messageId)) {
                    console.log(`[dedup] Skipping duplicate message: ${item.messageId}`);
                    continue;
                }
                processedMessageIds.add(item.messageId);
                // Auto-cleanup after 30s to prevent memory leak
                setTimeout(() => processedMessageIds.delete(item.messageId), MESSAGE_ID_TTL_MS);
            }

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

// ── OTHER ROUTES (unchanged) ──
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