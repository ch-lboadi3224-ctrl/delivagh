const { default: makeWASocket, DisconnectReason, useMultiFileAuthState } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const axios = require('axios');

const BACKEND_URL = 'https://web-production-a3a4.up.railway.app';

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');

    const sock = makeWASocket({
        auth: state,
        printQRInTerminal: false,
    });

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            console.log('Scan this QR code with your WhatsApp:');
            qrcode.generate(qr, { small: true });
        }

        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('Connection closed. Reconnecting:', shouldReconnect);
            if (shouldReconnect) {
                connectToWhatsApp();
            }
        } else if (connection === 'open') {
            console.log('WhatsApp connected successfully!');
        }
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;

        for (const msg of messages) {
            if (msg.key.fromMe) continue;

            const fromNumber = msg.key.remoteJid;
            const incomingMsg = msg.message?.conversation ||
                msg.message?.extendedTextMessage?.text || '';

            if (!incomingMsg) continue;

            console.log('Message from ' + fromNumber + ': ' + incomingMsg);

            try {
                // Send to your backend for processing
                const response = await axios.post(BACKEND_URL + '/whatsapp/baileys', {
                    From: 'whatsapp:' + fromNumber.replace('@s.whatsapp.net', ''),
                    Body: incomingMsg,
                    To: 'whatsapp:baileys'
                });

                const replyText = response.data.reply;

                if (replyText) {
                    await sock.sendMessage(fromNumber, { text: replyText });
                    console.log('Reply sent to ' + fromNumber);
                }
            } catch (error) {
                console.log('Error processing message:', error.message);
                await sock.sendMessage(fromNumber, { text: 'Sorry, something went wrong. Please try again.' });
            }
        }
    });
}

connectToWhatsApp();