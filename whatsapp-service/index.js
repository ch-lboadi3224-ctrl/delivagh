const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const axios = require('axios');

const BACKEND_URL = 'https://web-production-a3a4.up.railway.app';

const client = new Client({
    authStrategy: new LocalAuth(),
    puppeteer: {
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    }
});

client.on('qr', (qr) => {
    console.log('Scan this QR code:');
    qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
    console.log('WhatsApp connected successfully!');
});

client.on('message', async (msg) => {
    if (msg.fromMe) return;

    console.log('Message from ' + msg.from + ': ' + msg.body);

    try {
        const response = await axios.post(BACKEND_URL + '/whatsapp/baileys', {
            From: 'whatsapp:' + msg.from.replace('@c.us', ''),
            Body: msg.body,
            To: 'whatsapp:baileys'
        });

        const replyText = response.data.reply;
        if (replyText) {
            await msg.reply(replyText);
            console.log('Reply sent to ' + msg.from);
        }
    } catch (error) {
        console.log('Error processing message:', error.message);
        await msg.reply('Sorry, something went wrong. Please try again.');
    }
});

client.initialize();