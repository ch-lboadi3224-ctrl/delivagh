const axios = require('axios');
const supabase = require('./supabase');

const { orderIdFromReference, koraReference } = require('../utils/koraReference');

/**
 * The shop's Kora split rule (a KPY-SAS-... reference set up on the Kora
 * dashboard), or null. Without one the whole payment settles to Delivagh.
 * Never throws: a missing column or lookup error must not block a payment.
 */
async function getSplitReference(order) {
    try {
        let q = supabase.from('businesses').select('kora_split_reference');
        q = order.business_id ? q.eq('id', order.business_id) : q.eq('name', order.business_name);
        const { data, error } = await q.limit(1).maybeSingle();
        if (error) throw new Error(error.message);
        const ref = String(data?.kora_split_reference || '').trim();
        return ref || null;
    } catch (e) {
        console.error('[Kora] Split lookup failed — charging without split:', e.message);
        return null;
    }
}

const isSplitError = msg => /split/i.test(String(msg || ''));

/**
 * POST to Kora with the shop's split. If Kora refuses the split (for example
 * split payments are not enabled on the account yet), retry once without it
 * under a fresh reference, so the customer can still pay.
 */
/**
 * Off until Kora enables split payments on the account: set KORA_SPLIT_ENABLED=1 then.
 * Not async on purpose: with the flag off this returns axios.post's own promise, so
 * timing is exactly as before.
 */
function postWithSplit(url, payload, order, config) {
    if (process.env.KORA_SPLIT_ENABLED !== '1') return axios.post(url, payload, config);
    return postWithSplitRule(url, payload, order, config);
}

async function postWithSplitRule(url, payload, order, config) {
    const splitRef = await getSplitReference(order);
    if (!splitRef) return axios.post(url, payload, config);
    try {
        console.log('[Kora] Using split rule', splitRef, 'for order', order.id);
        return await axios.post(url, { ...payload, split_reference: splitRef }, config);
    } catch (error) {
        const msg = error.response?.data?.message || error.message;
        if (!error.response || !isSplitError(msg)) throw error;
        console.error('[Kora] SPLIT REJECTED for order', order.id, '| rule', splitRef, '|', msg, '— retrying without split; settle this shop manually');
        return axios.post(url, { ...payload, reference: payload.reference + '-NS' }, config);
    }
}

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

    // Step D — Initiate the charge
    const chargePayload = {
        reference: koraReference('DELIVAGH-', order.id, !!order.kora_transaction_ref),
        amount: parseFloat(order.total_amount),
        currency: 'GHS',
        customer: {
            name: order.customer_name || 'Customer',
            email: order.id + '@delivagh.app'
        },
        mobile_money: {
            number: sanitizedNumber
        },
        merchant_bears_cost: true,
        notification_url: process.env.KORA_WEBHOOK_URL
    };

    console.log('[Kora] Initiating charge:', JSON.stringify(chargePayload, null, 2));

    // FIX 7 — Kora API timeout with AbortController
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000); // 8 seconds

    try {
        const response = await postWithSplit(
            'https://api.korapay.com/merchant/api/v1/charges/mobile-money',
            chargePayload,
            order,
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
        
        // CASE 2: OTP — collected via WhatsApp bot (activePhaseHandler), not auto-submitted
        if (authModel === 'OTP') {
            console.log('[Kora] OTP required for order:', order.id, '— will be collected via bot');
            return chargeData;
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
        const errorData = error.response?.data?.data || {};
        console.error('[Kora] Charge failed:', errorMsg, '| details:', JSON.stringify(errorData));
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

/**
 * Generate a Kora payment link for manual/AirtelTigo payments
 */
async function generateKoraPaymentLink(order) {
    try {
        const response = await postWithSplit(
            'https://api.korapay.com/merchant/api/v1/charges/initialize',
            {
                reference: koraReference('DELIVAGH-LINK-', order.id, !!order.retry),
                amount: parseFloat(order.total_amount),
                currency: 'GHS',
                narration: `Payment for order at ${order.business_name}`,
                customer: {
                    name: order.customer_name || 'Customer',
                    email: order.id + '@delivagh.app'
                },
                merchant_bears_cost: true,
                notification_url: process.env.KORA_WEBHOOK_URL
            },
            order,
            {
                headers: {
                    'Authorization': `Bearer ${process.env.KORA_SECRET_KEY}`,
                    'Content-Type': 'application/json'
                },
                timeout: 10000
            }
        );

        const data = response.data.data || response.data;
        console.log('[Kora] Payment link generated for order:', order.id, '| link:', data.checkout_url);
        return { success: true, link: data.checkout_url, reference: data.reference };
    } catch (error) {
        const errorMsg = error.response?.data?.message || error.message;
        console.error('[Kora] Payment link generation failed:', errorMsg);
        return { success: false, error: errorMsg };
    }
}

module.exports = {
    initiateKoraMoMoCharge,
    verifyKoraCharge,
    generateKoraPaymentLink,
    orderIdFromReference,
    koraReference
};
