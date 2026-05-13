const axios = require('axios');

/**
 * Initiate Kora Mobile Money Charge
 * @param {Object} order - Order object with momo_number, momo_network, total_amount, customer_phone, id
 * @returns {Promise<Object>} - Kora charge response data
 */
async function initiateKoraMoMoCharge(order) {
    // Step A — Validate inputs
    if (!order.momo_number || !order.momo_network) {
        throw new Error('Missing required fields: momo_number and momo_network');
    }

    if (order.momo_network.toLowerCase() === 'airteltigo') {
        throw new Error('AirtelTigo not routed through Kora — should not reach here');
    }

    // FIX 5 — Kora minimum amount guard
    const KORA_GHS_MINIMUM = 10;
    const amount = parseFloat(order.total_amount);
    if (amount < KORA_GHS_MINIMUM) {
        throw new Error(`[Kora] Order total GHS ${amount.toFixed(2)} is below minimum charge amount of GHS ${KORA_GHS_MINIMUM}. Customer should pay cash on delivery/pickup.`);
    }

    // Step B — Sanitize phone number
    let sanitizedNumber = order.momo_number;
    
    // Strip "whatsapp:" prefix first
    sanitizedNumber = sanitizedNumber.replace(/^whatsapp:/i, '');
    
    // Strip all non-digit characters
    sanitizedNumber = sanitizedNumber.replace(/\D/g, '');
    
    // Handle leading "0" → replace with "233"
    if (sanitizedNumber.startsWith('0')) {
        sanitizedNumber = '233' + sanitizedNumber.substring(1);
    }
    
    // Handle "+233" → strip the "+"
    if (sanitizedNumber.startsWith('+233')) {
        sanitizedNumber = sanitizedNumber.substring(1);
    }
    
    // If already starts with "233", leave as-is
    
    console.log('[Kora] Phone sanitized:', order.momo_number, '→', sanitizedNumber);

    // Step C — Map network to Kora operator slug
    const networkLower = order.momo_network.toLowerCase();
    let koraOperatorSlug;
    
    if (networkLower === 'mtn') {
        koraOperatorSlug = 'mtn';
    } else if (networkLower === 'telecel') {
        koraOperatorSlug = 'telecel';
    } else {
        throw new Error(`Unsupported network: ${order.momo_network}`);
    }

    // Step D — Initiate the charge
    const chargePayload = {
        reference: 'DELIVAGH-' + order.id,
        amount: parseFloat(order.total_amount),
        currency: 'GHS',
        customer: {
            name: order.customer_phone.replace(/^whatsapp:/i, ''),
            email: order.id + '@delivagh.app'
        },
        mobile_money: {
            number: sanitizedNumber  // FIXED: Changed from mobile_number to number (per Kora API docs)
        },
        merchant_bears_cost: true,
        notification_url: process.env.KORA_WEBHOOK_URL
    };

    console.log('[Kora] Initiating charge:', JSON.stringify(chargePayload, null, 2));

    // FIX 7 — Kora API timeout with AbortController
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000); // 8 seconds

    try {
        const response = await axios.post(
            'https://api.korapay.com/merchant/api/v1/charges/mobile-money',
            chargePayload,
            {
                headers: {
                    'Authorization': `Bearer ${process.env.KORA_SECRET_KEY}`,
                    'Content-Type': 'application/json'
                },
                signal: controller.signal,
                timeout: 8000
            }
        );

        const chargeData = response.data.data || response.data;
        const authModel = chargeData.auth_model;
        const transactionRef = chargeData.transaction_reference;

        console.log('[Kora] Charge initiated | order:', order.id, '| network:', order.momo_network, '| auth_model:', authModel, '| ref:', transactionRef);

        // Step E — Handle auth_model from the charge response
        
        // CASE 1: STK_PROMPT
        if (authModel === 'STK_PROMPT') {
            console.log('[Kora] STK prompt sent to customer | order:', order.id);
            return chargeData;
        }
        
        // CASE 2: OTP
        if (authModel === 'OTP') {
            console.log('[Kora] OTP required for order:', order.id);
            
            // SANDBOX_ONLY: remove in production
            // In production, if auth_model === "OTP", the customer must provide
            // the OTP via the bot before calling the authorize endpoint.
            // Check KORA_ENV or NODE_ENV before auto-submitting.
            if (process.env.NODE_ENV !== 'production') {
                // Sandbox environment - auto-submit test OTP
                console.log('[Kora] Sandbox mode - auto-submitting test OTP');
                
                try {
                    const authorizeResponse = await axios.post(
                        'https://api.korapay.com/merchant/api/v1/charges/mobile-money/authorize',
                        {
                            reference: transactionRef,
                            token: '123456' // SANDBOX_ONLY: hardcoded test OTP
                        },
                        {
                            headers: {
                                'Authorization': `Bearer ${process.env.KORA_SECRET_KEY}`,
                                'Content-Type': 'application/json'
                            },
                            timeout: 15000
                        }
                    );

                    const authorizeData = authorizeResponse.data.data || authorizeResponse.data;
                    const newAuthModel = authorizeData.auth_model;

                    if (newAuthModel === 'STK_PROMPT') {
                        console.log('[Kora] OTP accepted, STK prompt sent | order:', order.id);
                    } else if (newAuthModel === 'REDIRECT') {
                        console.log('[Kora] REDIRECT auth model returned | order:', order.id, '| this may require additional handling in production');
                    } else {
                        console.log('[Kora] Unexpected auth_model after OTP:', newAuthModel, '| order:', order.id);
                    }

                    return authorizeData;
                } catch (authorizeError) {
                    const errorMsg = authorizeError.response?.data?.message || authorizeError.message;
                    console.log('[Kora] Authorize call failed:', errorMsg);
                    // Do not throw — return the original charge data
                    return chargeData;
                }
            } else {
                // Production environment - OTP collection not yet implemented
                // TODO: implement real OTP collection flow if needed
                throw new Error('[Kora] OTP auth_model received in production — OTP collection not yet implemented');
            }
        }
        
        // CASE 3: REDIRECT
        if (authModel === 'REDIRECT') {
            console.log('[Kora] REDIRECT auth model — not yet handled | order:', order.id);
            return chargeData;
        }
        
        // CASE 4: Unknown or missing auth_model
        console.log('[Kora] Unknown auth_model:', authModel, '| order:', order.id);
        return chargeData;

    } catch (error) {
        // FIX 7 — Handle timeout errors
        if (error.code === 'ECONNABORTED' || error.name === 'AbortError' || error.message?.includes('timeout')) {
            console.error('[Kora] Payment request timed out');
            throw new Error('[Kora] Payment request timed out. Please try again.');
        }
        
        const errorMsg = error.response?.data?.message || error.message;
        console.error('[Kora] Charge failed:', errorMsg);
        throw new Error('[Kora] Charge failed: ' + errorMsg);
    } finally {
        clearTimeout(timeout);
    }
}

/**
 * Verify Kora Charge
 * @param {string} reference - Kora transaction reference
 * @returns {Promise<Object>} - Kora charge verification data
 */
async function verifyKoraCharge(reference) {
    try {
        const response = await axios.get(
            `https://api.korapay.com/merchant/api/v1/charges/${reference}`,
            {
                headers: {
                    'Authorization': `Bearer ${process.env.KORA_SECRET_KEY}`
                },
                timeout: 10000
            }
        );

        return response.data.data || response.data;
    } catch (error) {
        const errorMsg = error.response?.data?.message || error.message;
        console.error('[Kora] Verify failed:', errorMsg);
        throw new Error('[Kora] Verify failed: ' + errorMsg);
    }
}

module.exports = {
    initiateKoraMoMoCharge,
    verifyKoraCharge
};
