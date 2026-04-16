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
        if (rawTo !== cleanTo) {
            console.log('sendWhatsApp recipient normalized from "' + rawTo + '" to "' + cleanTo + '"');
        }
        if (!META_PHONE_NUMBER_ID || !META_ACCESS_TOKEN) {
            throw new Error('META_PHONE_NUMBER_ID or META_ACCESS_TOKEN not configured');
        }

        const response = await axios.post(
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
        const metaData = e?.response?.data;
        if (metaData) {
            const metaMsg = metaData?.error?.message || metaData?.error?.error_user_msg || metaData?.message;
            console.log('Meta API error for ' + cleanTo + ':', JSON.stringify(metaData));
            throw new Error(metaMsg ? ('Meta API: ' + metaMsg) : ('Meta API failed with status ' + (e?.response?.status || '?')));
        }
        throw new Error(e?.message || 'sendWhatsApp failed');
    }
}

module.exports = { sendWhatsApp };
