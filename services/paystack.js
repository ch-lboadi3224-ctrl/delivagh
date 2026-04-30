const axios = require('axios');

const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
const BASE_URL = 'https://api.paystack.co';
const defaultCallbackUrl = 'https://api.delivagh.app/payment/verify';
const CALLBACK_URL = process.env.PAYSTACK_CALLBACK_URL || defaultCallbackUrl;

async function initializePayment(email, amount, orderId, customerPhone, splitCode = null) {
    try {
        if (!PAYSTACK_SECRET) throw new Error('PAYSTACK_SECRET_KEY not set');
        if (!amount || amount <= 0) throw new Error('Invalid amount: ' + amount);

        const amountKobo = Math.round(amount * 100);
        console.log('Paystack init:', { email, amountKobo, orderId });

        const response = await axios.post(
            BASE_URL + '/transaction/initialize',
            {
                email,
                amount: amountKobo,
                currency: 'GHS',
                reference: 'DELIVAGH_' + orderId.substring(0, 8).toUpperCase() + '_' + Date.now(),
                metadata: {
                    order_id: orderId,
                    customer_phone: customerPhone,
                    custom_fields: [
                        { display_name: 'Order ID', variable_name: 'order_id', value: String(orderId) },
                        { display_name: 'Customer Phone', variable_name: 'customer_phone', value: String(customerPhone) }
                    ]
                },
                callback_url: CALLBACK_URL,
                ...(splitCode && { split_code: splitCode })
            },
            {
                headers: {
                    Authorization: 'Bearer ' + PAYSTACK_SECRET,
                    'Content-Type': 'application/json'
                },
                timeout: 10000
            }
        );
        return response.data.data;
    } catch (error) {
        console.log('Paystack init error:', error.response?.data || error.message);
        return null;
    }
}

async function verifyPayment(reference) {
    try {
        if (!PAYSTACK_SECRET) throw new Error('PAYSTACK_SECRET_KEY not set');
        if (!reference) throw new Error('No reference provided');

        const response = await axios.get(
            BASE_URL + '/transaction/verify/' + encodeURIComponent(reference),
            {
                headers: { Authorization: 'Bearer ' + PAYSTACK_SECRET },
                timeout: 10000
            }
        );

        const data = response.data.data;
        if (data.status !== 'success') {
            console.log('Paystack verify: status not success:', data.status);
            return null;
        }
        return data;
    } catch (error) {
        console.log('Paystack verify error:', error.response?.data || error.message);
        return null;
    }
}

module.exports = { initializePayment, verifyPayment };