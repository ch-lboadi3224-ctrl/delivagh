const axios = require('axios');

const META_PHONE_NUMBER_ID = process.env.META_PHONE_NUMBER_ID;
const META_ACCESS_TOKEN = process.env.META_ACCESS_TOKEN;

async function sendWhatsApp(to, message) {
    try {
        const cleanTo = to.replace('whatsapp:', '').replace('+', '').trim();
        await axios.post(
            `https://graph.facebook.com/v18.0/${META_PHONE_NUMBER_ID}/messages`,
            {
                messaging_product: 'whatsapp',
                to: cleanTo,
                type: 'text',
                text: { body: message }
            },
            {
                headers: {
                    Authorization: `Bearer ${META_ACCESS_TOKEN}`,
                    'Content-Type': 'application/json'
                }
            }
        );
        console.log('Meta API message sent to ' + cleanTo);
    } catch (e) {
        console.log('Meta API error:', e.response?.data || e.message);
    }
}

module.exports = { sendWhatsApp };
