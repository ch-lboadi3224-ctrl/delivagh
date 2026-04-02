const express = require('express');
const router = express.Router();
const { handleIncomingMessage, handleBaileysMessage, notifyCustomer } = require('../controllers/whatsappController');

router.post('/webhook', handleIncomingMessage);
router.post('/baileys', handleBaileysMessage);
router.post('/notify', notifyCustomer);

module.exports = router;