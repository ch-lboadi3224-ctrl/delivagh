const axios = require('axios');

const META_PHONE_NUMBER_ID = process.env.META_PHONE_NUMBER_ID;
const META_ACCESS_TOKEN = process.env.META_ACCESS_TOKEN;

function normalizePhoneNumber(to) {
    const rawTo = String(to || '').trim();
    const withoutPrefix = rawTo.replace(/^whatsapp:\+?/i, '');
    const cleanTo = withoutPrefix.replace(/\D/g, '');
    return { rawTo, cleanTo };
}

async function sendWhatsApp(to, message) {
    const { rawTo, cleanTo } = normalizePhoneNumber(to);
    if (!cleanTo) {
        const error = new Error('Invalid WhatsApp recipient number');
        error.details = { rawTo };
        throw error;
    }

    try {
<<<<<<< HEAD
        if (rawTo !== cleanTo) {
            console.log('sendWhatsApp recipient normalized from "' + rawTo + '" to "' + cleanTo + '"');
        }
        await axios.post(
=======
        const cleanTo = to.replace('whatsapp:', '').replace('+', '').trim();

        if (!META_PHONE_NUMBER_ID || !META_ACCESS_TOKEN) {
            throw new Error('META_PHONE_NUMBER_ID or META_ACCESS_TOKEN not configured');
        }

        const response = await axios.post(
>>>>>>> 31b0a78 (order Fix)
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
        console.log('Meta API message sent to ' + cleanTo + ' - Response ID:', response.data?.messages?.[0]?.id);
        return response.data;
    } catch (e) {
<<<<<<< HEAD
        if (e.response?.data) {
            console.log('Meta API error for ' + cleanTo + ':', JSON.stringify(e.response.data));
        } else {
            console.log('Meta API request failure for ' + cleanTo + ':', e.message);
        }
=======
        const errorMsg = e.response?.data?.error?.message || e.message;
        console.error('Meta API error:', errorMsg);
>>>>>>> 31b0a78 (order Fix)
        throw e;
    }
}

module.exports = { sendWhatsApp };
