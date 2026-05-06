const axios = require('axios');

const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
const BASE_URL = 'https://api.paystack.co';
const defaultCallbackUrl = 'https://api.delivagh.app/payment/verify';
const CALLBACK_URL = process.env.PAYSTACK_CALLBACK_URL || defaultCallbackUrl;

// ── MOMO NETWORK DETECTION ──
function detectMomoNetwork(phone) {
    let normalized = String(phone || '').replace(/\D/g, '');
    
    // Normalize to 0-prefix format for detection
    if (normalized.startsWith('233')) {
        normalized = '0' + normalized.substring(3);
    } else if (!normalized.startsWith('0')) {
        normalized = '0' + normalized;
    }
    
    console.log('[network-detect] Normalized phone:', normalized);
    
    // MTN Ghana: 024, 054, 055, 059, 025, 053
    if (/^0(24|54|55|59|25|53)/.test(normalized)) {
        console.log('[network-detect] Detected: MTN');
        return 'mtn';
    }
    
    // Telecel Ghana (formerly Vodafone): 020, 050
    if (/^0(20|50)/.test(normalized)) {
        console.log('[network-detect] Detected: Telecel (vod)');
        return 'vod';
    }
    
    // AirtelTigo: 026, 056, 027, 057
    if (/^0(26|56|27|57)/.test(normalized)) {
        console.log('[network-detect] Detected: AirtelTigo (atl)');
        return 'atl';
    }
    
    console.log('[network-detect] ⚠️ Unknown network for prefix:', normalized.substring(0, 3));
    return null;
}

// ── NORMALIZE PHONE TO 233 FORMAT ──
function normalizePhoneTo233(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.startsWith('233')) return digits;
    if (digits.startsWith('0')) return '233' + digits.substring(1);
    return '233' + digits;
}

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

// ── DIRECT MOMO CHARGE ──
async function chargeMomo(email, amount, momoNumber, network, orderId, businessName, customerPhone, splitCode = null) {
    try {
        if (!PAYSTACK_SECRET) throw new Error('PAYSTACK_SECRET_KEY not set');
        if (!amount || amount <= 0) throw new Error('Invalid amount: ' + amount);
        if (!momoNumber) throw new Error('MoMo number required');
        if (!network) throw new Error('Network provider required');

        const amountPesewas = Math.round(amount * 100);
        const phone233 = normalizePhoneTo233(momoNumber);
        
        console.log('[paystack-momo] Charging:', { email, amountPesewas, phone233, network, orderId, hasSplitCode: !!splitCode });

        // Build charge payload
        const chargePayload = {
            email,
            amount: amountPesewas,
            currency: 'GHS',
            mobile_money: {
                phone: phone233,
                provider: network
            },
            metadata: {
                order_id: orderId,
                business_name: businessName,
                customer_phone: customerPhone
            }
        };

        // Only add split if vendor has a split_code configured
        // Never fail payment if split_code is missing - just charge to main account
        const hasSplitCode = splitCode && String(splitCode).trim() !== '';
        
        if (hasSplitCode) {
            chargePayload.split_code = String(splitCode).trim();
            console.log('[paystack-momo] ✅ Using vendor split_code:', splitCode);
            console.log('[paystack-momo] Split will be applied to this charge');
        } else {
            console.log('[paystack-momo] ⚠️ No split_code - charging to main account');
            console.log('[paystack-momo] Vendor will NOT receive split for this payment');
        }
        
        console.log('[paystack-momo] Final charge payload:', JSON.stringify(chargePayload, null, 2));

        const response = await axios.post(
            BASE_URL + '/charge',
            chargePayload,
            {
                headers: {
                    Authorization: 'Bearer ' + PAYSTACK_SECRET,
                    'Content-Type': 'application/json'
                },
                timeout: 15000
            }
        );

        console.log('[paystack-momo] Response:', response.data);
        return response.data;
    } catch (error) {
        console.error('[paystack-momo] Error:', error.response?.data || error.message);
        return { success: false, error: error.response?.data?.message || error.message };
    }
}

module.exports = { initializePayment, verifyPayment, chargeMomo, detectMomoNetwork, normalizePhoneTo233 };