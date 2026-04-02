const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const axios = require('axios');
const express = require('express');

const app = express();
app.use(express.json());

const BACKEND_URL = 'https://web-production-a3a4.up.railway.app';

let clientReady = false;

const client = new Client({
    authStrategy: new LocalAuth({ dataPath: 'auth_info' }),
    puppeteer: {
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
    }
});

client.on('qr', (qr) => {
    console.log('Scan this QR code with your WhatsApp:');
    qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
    clientReady = true;
    console.log('WhatsApp connected successfully!');
});

client.on('disconnected', (reason) => {
    clientReady = false;
    console.log('Disconnected:', reason);
    setTimeout(() => client.initialize(), 5000);
});

client.on('message', async (msg) => {
    if (msg.fromMe) return;

    const fromNumber = 'whatsapp:' + msg.from.replace('@c.us', '');
    const incomingMsg = msg.body;

    if (!incomingMsg) return;

    console.log('Message from ' + fromNumber + ': ' + incomingMsg);

    try {
        const response = await axios.post(BACKEND_URL + '/whatsapp/baileys', {
            From: fromNumber,
            Body: incomingMsg,
            To: 'whatsapp:baileys'
        });

        const replyText = response.data.reply;
        if (replyText) {
            await msg.reply(replyText);
            console.log('Reply sent to ' + fromNumber);
        }
    } catch (error) {
        console.log('Error processing message:', error.message);
        await msg.reply('Sorry, something went wrong. Please try again.');
    }
});

// Send message endpoint - called by main backend
app.post('/send', async (req, res) => {
    const { to, message } = req.body;

    if (!clientReady) {
        return res.status(503).json({ success: false, error: 'WhatsApp not connected' });
    }

    try {
        // to can be "+233XXXXXXXX" or "233XXXXXXXX"
        const jid = to.replace('+', '') + '@c.us';
        await client.sendMessage(jid, { text: message });
        console.log('Message sent to ' + to);
        res.json({ success: true });
    } catch (e) {
        console.log('Send error:', e.message);
        res.status(500).json({ success: false, error: e.message });
    }
});

app.listen(3001, () => console.log('WhatsApp service running on port 3001'));

client.initialize();