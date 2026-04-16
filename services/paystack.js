const axios = require('axios');

const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
const BASE_URL = 'https://api.paystack.co';
const defaultCallbackUrl = 'https://web-production-a167.up.railway.app/payment/verify';
const CALLBACK_URL = process.env.PAYSTACK_CALLBACK_URL || defaultCallbackUrl;

async function initializePayment(email, amount, orderId, customerPhone) {
    try {
        console.log('Paystack init:', { email, amount: Math.round(amount * 100), orderId });
        const response = await axios.post(
            BASE_URL + '/transaction/initialize',
            {
                email: email,
                amount: Math.round(amount * 100),
                currency: 'GHS',
                reference: 'DELIVAGH_' + Date.now(), // simplified reference
                metadata: {
                    order_id: orderId,
                    customer_phone: customerPhone,
                    custom_fields: [
                        { display_name: 'Order ID', variable_name: 'order_id', value: String(orderId) },
                        { display_name: 'Customer Phone', variable_name: 'customer_phone', value: String(customerPhone) }
                    ]
                },
                callback_url: CALLBACK_URL
            },
            {
                headers: {
                    Authorization: 'Bearer ' + PAYSTACK_SECRET,
                    'Content-Type': 'application/json'
                }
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
        const response = await axios.get(
            BASE_URL + '/transaction/verify/' + reference,
            {
                headers: { Authorization: 'Bearer ' + PAYSTACK_SECRET },
                timeout: 10000
            }
        );
        return response.data.data;
    } catch (error) {
        console.log('Paystack verify error:', error.message);
        return null;
    }
}

module.exports = { initializePayment, verifyPayment };