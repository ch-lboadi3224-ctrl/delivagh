const express = require('express');
const router = express.Router();
const { handleIncomingMessage, notifyCustomer } = require('../controllers/whatsappController');

router.post('/webhook', handleIncomingMessage);
router.post('/notify', notifyCustomer);

module.exports = router;