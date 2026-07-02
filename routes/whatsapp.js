const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { handleMetaMessage, dispatchMetaIncomingMessage, collectWhatsAppTextMessagesFromPayload, notifyCustomer, broadcastMessage, updateSettings, resyncBusinesses } = require('../controllers/whatsappController');
const requireAdmin = require('../middleware/requireAdmin');
const requireVendor = require('../middleware/requireVendor');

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
// All payloads are encrypted — must decrypt with RSA private key + AES-128-GCM
router.post('/webhook/flow', express.json(), async (req, res) => {
    try {
        const { encrypted_flow_data, encrypted_aes_key, initial_vector } = req.body;

        // Step 1: Decrypt AES key using RSA private key
        const privateKey = (process.env.FLOW_PRIVATE_KEY || '').replace(/\\n/g, '\n');
        const decryptedAesKey = crypto.privateDecrypt(
            {
                key: privateKey,
                padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
                oaepHash: 'sha256'
            },
            Buffer.from(encrypted_aes_key, 'base64')
        );

        // Step 2: Decrypt flow data using AES-128-GCM
        const iv = Buffer.from(initial_vector, 'base64');
        const encryptedData = Buffer.from(encrypted_flow_data, 'base64');
        const TAG_LENGTH = 16;
        const encryptedBody = encryptedData.slice(0, -TAG_LENGTH);
        const authTag = encryptedData.slice(-TAG_LENGTH);

        const decipher = crypto.createDecipheriv('aes-128-gcm', decryptedAesKey, iv);
        decipher.setAuthTag(authTag);
        const decryptedBody = Buffer.concat([
            decipher.update(encryptedBody),
            decipher.final()
        ]);

        const payload = JSON.parse(decryptedBody.toString('utf-8'));
        console.log('[flow] Decrypted payload:', JSON.stringify(payload));

        // Step 3: Build response based on action
        let responseData;

        if (payload.action === 'ping') {
            responseData = { data: { status: 'active' } };
        } else if (payload.action === 'INIT' || payload.action === 'data_exchange') {
            const screenData = payload.data || {};
            const name = screenData.full_name || screenData.name || '';
            const email = screenData.email || '';

            responseData = {
                screen: 'SUCCESS',
                data: { extension_message_response: { params: { flow_token: payload.flow_token } } }
            };
        } else {
            responseData = { data: { status: 'active' } };
        }

        // Step 4: Encrypt response
        const responseJson = JSON.stringify(responseData);
        const flippedIv = Buffer.from(iv.map(b => ~b & 0xff));

        const cipher = crypto.createCipheriv('aes-128-gcm', decryptedAesKey, flippedIv);
        const encryptedResponse = Buffer.concat([
            cipher.update(responseJson, 'utf-8'),
            cipher.final(),
            cipher.getAuthTag()
        ]);

        res.send(encryptedResponse.toString('base64'));

    } catch (err) {
        console.error('[flow] Encryption error:', err.message);
        res.status(500).send('');
    }
});
router.post('/notify', requireVendor, notifyCustomer);
router.post('/broadcast', requireVendor, broadcastMessage);
router.post('/settings', requireAdmin, updateSettings);
router.post('/resync-businesses', requireAdmin, resyncBusinesses);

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