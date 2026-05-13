const { detectNetwork } = require('./detectNetwork');
const axios = require('axios');
const { initiateKoraMoMoCharge } = require('../services/koraPayment');

/**
 * Generate temporary email from phone number for Paystack
 */
function generateTempEmail(phone) {
    const num = phone.replace(/\D/g, '');
    return `${num}@delivagh.app`;
}

/**
 * Generate Paystack payment link
 */
async function generatePaystackLink(amount, orderId, customerPhone, businessName) {
    try {
        const response = await axios.post(
            'https://api.paystack.co/transaction/initialize',
            {
                email: generateTempEmail(customerPhone),
                amount: Math.round(amount * 100), // Convert to pesewas
                reference: `DLVGH_${orderId}`,
                callback_url: `${process.env.API_BASE_URL || 'https://api.delivagh.app'}/paystack/verify`,
                metadata: {
                    orderId: orderId,
                    customerPhone: customerPhone,
                    businessName: businessName,
                    custom_fields: [
                        {
                            display_name: 'Order ID',
                            variable_name: 'order_id',
                            value: orderId
                        },
                        {
                            display_name: 'Business',
                            variable_name: 'business_name',
                            value: businessName
                        }
                    ]
                }
            },
            {
                headers: {
                    Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        if (response.data.status && response.data.data.authorization_url) {
            console.log('[Paystack] Link generated successfully for order:', orderId);
            return {
                success: true,
                link: response.data.data.authorization_url,
                reference: response.data.data.reference,
                access_code: response.data.data.access_code
            };
        } else {
            console.error('[Paystack] Link generation failed:', response.data);
            return { success: false, error: 'Invalid response from Paystack' };
        }
    } catch (error) {
        console.error('[Paystack] Link generation error:', error.response?.data || error.message);
        return { 
            success: false, 
            error: error.response?.data?.message || error.message 
        };
    }
}

/**
 * Route payment based on network
 * @returns {Object} - { method: 'stk_push' | 'payment_link' | 'alternatives', network: string, link?: string }
 */
async function routePayment(customerPhone, momoNumber, amount, orderId, businessName) {
    const network = detectNetwork(momoNumber);
    
    console.log(`[Payment] Network: ${network} Method: ${network === 'MTN' ? 'stk_push' : network === 'AIRTELTIGO' ? 'alternatives' : 'payment_link'} Order: ${orderId}`);
    
    if (network === 'MTN') {
        // PAYSTACK_DISABLED: Use existing STK push - do NOT change MTN implementation
        // return {
        //     method: 'stk_push',
        //     network: 'MTN'
        // };
        
        // FIX 5 & FIX 7 — Kora STK push for MTN with error handling
        try {
            const orderForKora = {
                id: orderId,
                momo_number: momoNumber,
                momo_network: network.toLowerCase(),
                total_amount: amount,
                customer_phone: customerPhone
            };
            const koraResult = await initiateKoraMoMoCharge(orderForKora);
            return {
                method: 'kora_stk',
                network: 'MTN',
                transaction_reference: koraResult.transaction_reference,
                auth_model: koraResult.auth_model
            };
        } catch (error) {
            console.error('[Payment] Kora MTN error:', error.message);
            
            // FIX 5 — Handle minimum amount error
            if (error.message && error.message.includes('below minimum charge amount')) {
                return {
                    method: 'kora_minimum_error',
                    network: 'MTN',
                    error: error.message
                };
            }
            
            // FIX 7 — Handle timeout error
            if (error.message && error.message.includes('timed out')) {
                return {
                    method: 'kora_timeout_error',
                    network: 'MTN',
                    error: error.message
                };
            }
            
            // Generic error
            return {
                method: 'kora_error',
                network: 'MTN',
                error: error.message
            };
        }
    } else if (network === 'AIRTELTIGO') {
        // AirtelTigo has OTP delivery issues - offer alternatives immediately
        return {
            method: 'alternatives',
            network: 'AIRTELTIGO'
        };
    } else {
        // PAYSTACK_DISABLED: Telecel and Unknown - try payment link (Telecel works with WhatsApp OTP)
        // const linkResult = await generatePaystackLink(amount, orderId, customerPhone, businessName);
        // 
        // if (linkResult.success) {
        //     return {
        //         method: 'payment_link',
        //         network: network,
        //         link: linkResult.link,
        //         reference: linkResult.reference,
        //         access_code: linkResult.access_code
        //     };
        // } else {
        //     return {
        //         method: 'payment_link',
        //         network: network,
        //         error: linkResult.error
        //     };
        // }
        
        // FIX 5 & FIX 7 — Kora STK push for Telecel with error handling
        try {
            const orderForKora = {
                id: orderId,
                momo_number: momoNumber,
                momo_network: network.toLowerCase(),
                total_amount: amount,
                customer_phone: customerPhone
            };
            const koraResult = await initiateKoraMoMoCharge(orderForKora);
            return {
                method: 'kora_stk',
                network: 'TELECEL',
                transaction_reference: koraResult.transaction_reference,
                auth_model: koraResult.auth_model
            };
        } catch (error) {
            console.error('[Payment] Kora Telecel error:', error.message);
            
            // FIX 5 — Handle minimum amount error
            if (error.message && error.message.includes('below minimum charge amount')) {
                return {
                    method: 'kora_minimum_error',
                    network: 'TELECEL',
                    error: error.message
                };
            }
            
            // FIX 7 — Handle timeout error
            if (error.message && error.message.includes('timed out')) {
                return {
                    method: 'kora_timeout_error',
                    network: 'TELECEL',
                    error: error.message
                };
            }
            
            // Generic error
            return {
                method: 'kora_error',
                network: 'TELECEL',
                error: error.message
            };
        }
    }
}

module.exports = {
    routePayment,
    generatePaystackLink,
    generateTempEmail,
    detectNetwork
};
