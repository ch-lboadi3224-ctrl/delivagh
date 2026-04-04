const express = require('express');
const router = express.Router();
const { handleIncomingMessage, handleBaileysMessage, notifyCustomer, broadcastMessage, updateSettings } = require('../controllers/whatsappController');

router.post('/notify', notifyCustomer);
router.post('/baileys', handleBaileysMessage);
router.post('/broadcast', broadcastMessage);
router.post('/settings', updateSettings);

module.exports = router;