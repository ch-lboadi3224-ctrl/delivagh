/**
 * Phase-based State Machine Router
 * 
 * This module handles ALL routing decisions BEFORE AI is called.
 * AI is only used for generating reply text, never for routing.
 */

const supabase = require('./supabase');

// Phase enum
const PHASES = {
    IDLE: 'idle',
    NAME_CONFIRM: 'name_confirm',
    BROWSING: 'browsing',
    ITEM_QTY: 'item_qty',
    CHECKOUT_CONFIRM: 'checkout_confirm',
    DELIVERY_TYPE: 'delivery_type',
    ADDRESS: 'address',
    PAYMENT_METHOD: 'payment_method',
    MOMO_NUMBER: 'momo_number',
    MOMO_NUMBER_INPUT: 'momo_number_input',
    CONTACT_PHONE: 'contact_phone',
    CONTACT_PHONE_INPUT: 'contact_phone_input',
    ORDER_PLACED: 'order_placed',
    AWAITING_MOMO_CONFIRM: 'awaiting_momo_confirm',
    AWAITING_MOMO_OTP: 'awaiting_momo_otp',
    REGISTRATION_NAME: 'registration_name',
    REGISTRATION_EMAIL: 'registration_email',
    SPECIAL_INSTRUCTIONS: 'special_instructions'
};

/**
 * Set phase with logging
 */
function setPhase(session, newPhase) {
    const old = session.phase;
    session.phase = newPhase;
    if (old !== newPhase) {
        console.log(`[phase] ${session.customer_phone} ${old} → ${newPhase}`);
    }
}

/**
 * Main router - determines which handler to use
 * Returns: { handler: string, session: object }
 */
async function routeMessage(session, message) {
    // FIRST: check if we're waiting for a numbered text choice
    if (session.awaiting_text_choice && session.text_choice_options?.length) {
        return { handler: 'text_choice', session };
    }

    const msgLower = message.toLowerCase().trim();
    
    // RULE 1: Button payload (starts with ai_btn_)
    if (message.startsWith('ai_btn_')) {
        return { handler: 'button', session };
    }
    
    // RULE 3: Active phase (not idle or browsing)
    const activePhases = [
        PHASES.ITEM_QTY,
        PHASES.CHECKOUT_CONFIRM,
        PHASES.DELIVERY_TYPE,
        PHASES.ADDRESS,
        PHASES.PAYMENT_METHOD,
        PHASES.MOMO_NUMBER,
        PHASES.MOMO_NUMBER_INPUT,
        PHASES.CONTACT_PHONE,
        PHASES.CONTACT_PHONE_INPUT,
        PHASES.ORDER_PLACED,
        PHASES.AWAITING_MOMO_CONFIRM,
        PHASES.AWAITING_MOMO_OTP,
        PHASES.REGISTRATION_NAME,
        PHASES.REGISTRATION_EMAIL,
        PHASES.SPECIAL_INSTRUCTIONS
    ];
    
    console.log(`[router] Checking if phase '${session.phase}' is in activePhases:`, activePhases.includes(session.phase));
    
    if (activePhases.includes(session.phase)) {
        return { handler: 'active_phase', session };
    }
    
    // RULE 4: Idle or browsing - run smart-reset / command detection first
    return { handler: 'idle_browsing', session };
}

/**
 * Build cart summary text
 */
function buildCartSummary(cart) {
    if (!cart || cart.length === 0) return 'Your cart is empty.';
    
    const lines = cart.map(i => 
        `${i.quantity}x ${i.item_name} - GHS ${(i.item_price * i.quantity).toFixed(2)}`
    );
    const total = cart.reduce((s, i) => s + (i.item_price * i.quantity), 0);
    
    return lines.join('\n') + `\n──────────\nTotal: GHS ${total.toFixed(2)}`;
}

/**
 * Calculate cart total
 */
function calculateCartTotal(cart) {
    if (!cart || cart.length === 0) return 0;
    return cart.reduce((sum, i) => sum + (i.item_price * i.quantity), 0);
}

/**
 * Validate Ghanaian phone number
 */
function validateGhanaianPhone(phone) {
    const cleaned = phone.replace(/\D/g, '');
    return /^(0\d{9}|233\d{9})$/.test(cleaned);
}

/**
 * Parse quantity from user input
 */
function parseQuantity(input) {
    const cleaned = input.trim().toLowerCase();
    
    // Direct numbers
    const match = cleaned.match(/^\d+$/);
    if (match) {
        const qty = parseInt(match[0]);
        if (qty >= 1 && qty <= 20) return qty;
    }
    
    // "just 1", "2 please", etc.
    const wordMatch = cleaned.match(/(\d+)/);
    if (wordMatch) {
        const qty = parseInt(wordMatch[1]);
        if (qty >= 1 && qty <= 20) return qty;
    }
    
    // Word numbers
    const wordNumbers = {
        'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5,
        'six': 6, 'seven': 7, 'eight': 8, 'nine': 9, 'ten': 10
    };
    
    for (const [word, num] of Object.entries(wordNumbers)) {
        if (cleaned.includes(word)) return num;
    }
    
    return null;
}

/**
 * Check if message is affirmative
 */
function isAffirmative(msg) {
    const t = msg.toLowerCase().trim();
    return /^(yes+|yeah+|yep+|yh|y|sure|correct|right|ok+|okay|same|exactly|that'?s me|thats me|true|affirmative|uh huh|mhm|yea+|yas+|yass+|for sure|of course|absolutely|indeed|confirm(ed)?|👍|✅)\.?$/i.test(t);
}

module.exports = {
    PHASES,
    setPhase,
    routeMessage,
    buildCartSummary,
    calculateCartTotal,
    validateGhanaianPhone,
    parseQuantity,
    isAffirmative
};
