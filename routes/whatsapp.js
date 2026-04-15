const express = require('express');
const router = express.Router();
const { handleMetaMessage, dispatchMetaIncomingMessage, notifyCustomer, broadcastMessage, updateSettings, resyncBusinesses } = require('../controllers/whatsappController');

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
        const body = req.body;
        if (body.object !== 'whatsapp_business_account') return;

        const entry = body.entry?.[0];
        const changes = entry?.changes?.[0];
        const value = changes?.value;

        // Handle incoming messages
        if (value?.messages) {
            for (const message of value.messages) {
                if (message.type !== 'text') continue;

                const fromNumber = 'whatsapp:+' + message.from;
                const incomingMsg = message.text?.body;

                if (!incomingMsg) continue;

                console.log('Meta message from ' + fromNumber + ': ' + incomingMsg);

                dispatchMetaIncomingMessage({
                    fromNumber,
                    incomingMsg,
                    messageId: message.id
                }).catch(e => {
                    console.error('Webhook message processing error:', e.message, e.stack);
                });
            }
        }
    } catch (e) {
        console.error('Webhook processing error:', e.message, e.stack);
    }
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