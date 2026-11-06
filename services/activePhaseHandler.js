/**
 * Active Phase Handler
 *
 * Handles free-text input when bot is mid-flow (not idle/browsing).
 * Every step accepts typed answers as well as button taps, answers questions
 * and then repeats its own question, and lets the customer back out.
 * Anything a step does not understand is passed on to the browsing handler.
 */

const axios = require('axios');
const supabase = require('./supabase');
const { setPhase, PHASES, validateGhanaianPhone, buildCartSummary } = require('./phaseRouter');
const { placeOrder } = require('./orderHandler');
const { detectNetwork } = require('../utils/detectNetwork');
const { triggerKoraIfMomo } = require('../utils/koraHelper');
const { buildPaymentButtons, handleButtonPayload, substitutionButtons } = require('./buttonHandler');
const { MAX_QTY, parseQuantity, findMenuMentions, isQuestion, isNegative, isAffirmative, isCancel, isGreeting } = require('./menuMatcher');
const { getMenu, addItemsToCart, appendNote, cancelPrompt, answerThenReprompt } = require('./chatHelpers');

const passthrough = session => ({ reply: '__PASSTHROUGH__', session });
const press = (session, slug) => handleButtonPayload(session, 'ai_btn_0_' + slug);

const MENU_WORDS = /^(menu|show menu|see menu|view menu|the menu|show me the menu)$/i;
const SAME_NUMBER = /\b(same|this (number|one|line)|my whatsapp|whatsapp number|use this)\b|^(yes|yeah|ok|okay)\b/i;
const OTHER_NUMBER = /\b(different|another|other|new) (number|line|one)\b|^different$/i;

/**
 * A phone number typed anywhere in the message ("my number is 024 123 4567").
 * Returns { valid, number } or null when the message has no phone-like digits.
 */
function findPhone(text) {
    const m = String(text).match(/\+?\d[\d\s-]{6,}\d/);
    if (!m) return null;
    const number = m[0].replace(/[\s-]/g, '');
    return { valid: validateGhanaianPhone(number), number };
}

/**
 * Ways out that work at every checkout step: cancel, back to the menu, or a greeting.
 */
async function checkoutEscape(session, message, fromNumber) {
    if (isCancel(message)) return cancelPrompt(session, fromNumber);
    if (MENU_WORDS.test(message.trim()) || isGreeting(message)) {
        setPhase(session, PHASES.BROWSING);
        return passthrough(session);
    }
    return null;
}

async function paymentButtons(session) {
    const buttons = await buildPaymentButtons(session.business_name);
    return buttons.map(b => b.id === 'pay_cash'
        ? { ...b, title: session.delivery_type === 'pickup' ? 'Pay on Pickup' : 'Pay on Delivery' }
        : b
    );
}

function contactButtons(session) {
    return session.momo_number
        ? [
            { id: 'contact_same_wa', title: 'Same as WhatsApp' },
            { id: 'contact_same_momo', title: 'Same as MoMo' },
            { id: 'contact_diff', title: 'Different number' }
        ]
        : [
            { id: 'contact_same_wa', title: 'Same as WhatsApp' },
            { id: 'contact_diff', title: 'Different number' }
        ];
}

async function finishWithContact(session, number) {
    session.contact_phone = number;
    const orderResult = await placeOrder(session);
    // No order when the shop has just closed: the customer keeps their cart
    setPhase(session, orderResult.order ? PHASES.ORDER_PLACED : PHASES.BROWSING);
    return orderResult;
}

/**
 * Handle active phase input
 */
async function handleActivePhase(session, message, fromNumber) {
    const phase = session.phase;
    const msgTrimmed = message.trim();
    const msgL = msgTrimmed.toLowerCase();

    console.log(`[active-phase] Handling phase: ${phase}, message: ${msgTrimmed}`);

    let reply = null;
    let buttons = null;

    // A tap on the menu list ("More", a section) means they're browsing again.
    if (msgTrimmed.startsWith('nav:') && phase !== PHASES.AWAITING_MOMO_OTP) {
        session.pending_item = null;
        setPhase(session, PHASES.BROWSING);
        return passthrough(session);
    }

    // A shared location only answers the address question; elsewhere, keep the step.
    if (msgTrimmed.startsWith('📍') && phase !== PHASES.ADDRESS && phase !== PHASES.DELIVERY_TYPE) {
        return { reply: "Thanks for the location 📍 I'll ask for your delivery address at checkout — share it again then.", session };
    }

    switch (phase) {
        // ═══════════════════════════════════════════════════════════
        // ITEM QUANTITY — only a number is captured; anything else is handled normally
        // ═══════════════════════════════════════════════════════════

        case PHASES.ITEM_QTY: {
            const pending = session.pending_item;
            if (!pending?.item_name) {
                setPhase(session, PHASES.BROWSING);
                return passthrough(session);
            }

            // A different item ("actually waakye") means they changed their mind.
            const menu = await getMenu(session.business_name);
            const found = findMenuMentions(msgTrimmed, menu);
            const otherItem = found.ambiguous.length > 0 || found.matches.some(m => m.item.item_name !== pending.item_name);
            if (otherItem) {
                session.pending_item = null;
                setPhase(session, PHASES.BROWSING);
                return passthrough(session);
            }

            const quantity = parseQuantity(msgTrimmed);
            if (quantity != null) {
                if (quantity < 1) {
                    reply = `Please send a number from 1 to ${MAX_QTY}.`;
                    break;
                }
                if (quantity > MAX_QTY) {
                    reply = `We can take up to ${MAX_QTY} per item on WhatsApp. How many ${pending.item_name} would you like? For a bigger order, please call the vendor.`;
                    break;
                }
                const item = { item_name: pending.item_name, item_price: pending.item_price };
                return addItemsToCart(session, [{ item, qty: quantity }]);
            }

            if (isNegative(msgTrimmed)) {
                session.pending_item = null;
                setPhase(session, PHASES.BROWSING);
                reply = "No problem! Type *menu* to see everything, or tell me what you'd like.";
                break;
            }

            if (isQuestion(msgTrimmed) && found.matches.length === 0) {
                return answerThenReprompt(session, msgTrimmed, fromNumber, `How many ${pending.item_name} would you like?`);
            }

            // A short unclear reply ("abc", "hmm") keeps the question open; commands and
            // longer sentences are handled normally.
            const isCommand = isGreeting(msgTrimmed) || isCancel(msgTrimmed) || MENU_WORDS.test(msgTrimmed) ||
                /^(checkout|check out|done|status)$/i.test(msgTrimmed);
            if (!isCommand && msgTrimmed.split(/\s+/).length <= 3) {
                reply = `How many ${pending.item_name} would you like? Reply with a number, e.g. *2* — or type *menu* to pick something else.`;
                break;
            }

            session.pending_item = null;
            setPhase(session, PHASES.BROWSING);
            return passthrough(session);
        }

        // ═══════════════════════════════════════════════════════════
        // SPECIAL INSTRUCTIONS
        // ═══════════════════════════════════════════════════════════

        case PHASES.SPECIAL_INSTRUCTIONS: {
            if (/^(checkout|check out|done|place order|thats all|that's all)$/i.test(msgTrimmed) || MENU_WORDS.test(msgTrimmed)) {
                session.pending_item = null;
                setPhase(session, PHASES.BROWSING);
                return passthrough(session);
            }
            if (isNegative(msgTrimmed)) {
                session.pending_item = null;
                setPhase(session, PHASES.BROWSING);
                return { reply: 'No problem! Type *menu* to keep browsing or *checkout* when ready.', session };
            }
            appendNote(session, msgTrimmed);
            console.log('[special-instructions] Saved:', session.special_instructions);
            setPhase(session, PHASES.BROWSING);
            return {
                reply: `Got it! We'll pass that on to ${session.business_name}. 👍\n\nAnything else to add or type *checkout* to proceed.`,
                session
            };
        }

        // ═══════════════════════════════════════════════════════════
        // CHECKOUT CONFIRM — typed "yes" / "no" instead of the buttons
        // ═══════════════════════════════════════════════════════════

        case PHASES.CHECKOUT_CONFIRM: {
            const esc = await checkoutEscape(session, msgTrimmed, fromNumber);
            if (esc) return esc;
            if (isAffirmative(msgTrimmed)) return press(session, 'confirm_order');
            // "wait, add one kelewele too" names an item: handle it as an order, not just "go back"
            const namesItem = findMenuMentions(msgTrimmed, await getMenu(session.business_name)).matches.length > 0;
            if (!namesItem && (isNegative(msgTrimmed) || /\b(change|edit|wait|hold on)\b/i.test(msgTrimmed))) return press(session, 'keep_cart');
            // "add 1 sobolo", questions, etc.
            setPhase(session, PHASES.BROWSING);
            return passthrough(session);
        }

        // ═══════════════════════════════════════════════════════════
        // DELIVERY TYPE — plain text pickup/delivery input
        // ═══════════════════════════════════════════════════════════

        case PHASES.DELIVERY_TYPE: {
            const esc = await checkoutEscape(session, msgTrimmed, fromNumber);
            if (esc) return esc;
            const choices = [
                { id: 'pickup', title: 'Pickup' },
                { id: 'delivery', title: 'Delivery' }
            ];
            const isPickup = /\bpick ?up\b|\bcollect\b|\bi('ll| will) come\b/i.test(msgL) || msgL === '1';
            const isDelivery = /\bdeliver(y|ed)?\b|\bbring it\b|\bsend it\b/i.test(msgL) || msgL === '2';
            // A location pin means delivery to that place
            if (msgTrimmed.startsWith('📍')) {
                const result = await press(session, 'delivery');
                if (session.phase === PHASES.ADDRESS) return handleActivePhase(session, message, fromNumber);
                return result;
            }
            if (isQuestion(msgTrimmed)) return answerThenReprompt(session, msgTrimmed, fromNumber, 'Pickup or delivery?', choices);
            if (isPickup && !isDelivery) return press(session, 'pickup');
            if (isDelivery && !isPickup) return press(session, 'delivery');

            reply = "Please choose: *Pickup* or *Delivery*?";
            buttons = choices;
            break;
        }

        // ═══════════════════════════════════════════════════════════
        // ADDRESS
        // ═══════════════════════════════════════════════════════════

        case PHASES.ADDRESS: {
            // Shared location pin: "📍 Name, Address https://maps.google.com/?q=lat,lng"
            if (msgTrimmed.startsWith('📍')) {
                session.delivery_address = msgTrimmed.replace(/^📍\s*/, '');
                setPhase(session, PHASES.PAYMENT_METHOD);
                reply = 'Got it — delivery to your shared location 📍 How would you like to pay?';
                buttons = await paymentButtons(session);
                break;
            }
            const esc = await checkoutEscape(session, msgTrimmed, fromNumber);
            if (esc) return esc;
            if (/^(actually\s+)?(i('ll| will)\s+)?(pick ?up|collect it)\b/i.test(msgTrimmed)) return press(session, 'pickup');
            if (isQuestion(msgTrimmed)) return answerThenReprompt(session, msgTrimmed, fromNumber, "What's your delivery address?");
            if (isAffirmative(msgTrimmed) || isNegative(msgTrimmed)) {
                reply = "Please type your delivery address (e.g. Hall 7, KNUST or Osu Oxford Street).";
                break;
            }

            let address = msgTrimmed;

            // Extract location from Pidgin patterns:
            // "I dey Kasoa" → "Kasoa"
            // "I dey for Kasoa" → "Kasoa"
            // "I dey around Kasoa" → "Kasoa"
            // "I am at Kasoa" → "Kasoa"
            // "am at Kasoa" → "Kasoa"
            const pidginPatterns = [
                /^i\s+dey\s+(?:for\s+|around\s+|at\s+)?(.+)$/i,
                /^i(?:'?m|\s+am)\s+(?:at|in|around|near)\s+(.+)$/i,
                /^am\s+(?:at|in|around|near)\s+(.+)$/i,
                /^dey\s+(?:for\s+|around\s+)?(.+)$/i,
            ];

            for (const pattern of pidginPatterns) {
                const match = address.match(pattern);
                if (match) {
                    address = match[1].trim();
                    console.log(`[address] Extracted from Pidgin: "${msgTrimmed}" → "${address}"`);
                    break;
                }
            }

            if (!address || address.length === 0) {
                reply = "Please type your delivery address.";
                break;
            }

            session.delivery_address = address;

            setPhase(session, PHASES.PAYMENT_METHOD);
            reply = `Got it — delivery to ${address}. How would you like to pay?`;
            buttons = await paymentButtons(session);
            break;
        }

        // ═══════════════════════════════════════════════════════════
        // PAYMENT METHOD — typed "momo" / "cash" / "1" / "2"
        // ═══════════════════════════════════════════════════════════

        case PHASES.PAYMENT_METHOD: {
            const esc = await checkoutEscape(session, msgTrimmed, fromNumber);
            if (esc) return esc;
            const payButtons = await paymentButtons(session);
            const momoOn = payButtons.some(b => b.id === 'pay_momo');
            const wantsMomo = /\b(momo|mobile money|mtn|telecel|vodafone|airteltigo|at money)\b/i.test(msgL) || (msgL === '1' && momoOn);
            const wantsCash = /\b(cash|pay on (delivery|pickup)|on delivery|on pickup|when (it|you) (comes?|arrives?|reach))\b/i.test(msgL) || msgL === '2' || (msgL === '1' && !momoOn);

            if (isQuestion(msgTrimmed)) return answerThenReprompt(session, msgTrimmed, fromNumber, 'How would you like to pay?', payButtons);
            if (wantsMomo && momoOn) return press(session, 'pay_momo');
            if (wantsMomo && !momoOn) {
                reply = "Sorry, MoMo isn't available for this vendor right now. How would you like to pay?";
                buttons = payButtons;
                break;
            }
            if (wantsCash) return press(session, 'pay_cash');

            reply = "Please choose how to pay:";
            buttons = payButtons;
            break;
        }

        // ═══════════════════════════════════════════════════════════
        // MOMO NUMBER — buttons were shown, but the customer may type
        // ═══════════════════════════════════════════════════════════

        case PHASES.MOMO_NUMBER: {
            const esc = await checkoutEscape(session, msgTrimmed, fromNumber);
            if (esc) return esc;
            const phone = findPhone(msgTrimmed);
            if (phone && phone.valid) {
                session.momo_number = phone.number;
                setPhase(session, PHASES.CONTACT_PHONE);
                reply = 'What number should we call you on?';
                buttons = contactButtons(session);
                break;
            }
            if (phone) {
                reply = "Please enter a valid Ghanaian number (e.g. 0241234567)";
                break;
            }
            if (OTHER_NUMBER.test(msgTrimmed)) return press(session, 'momo_diff');
            if (SAME_NUMBER.test(msgTrimmed)) return press(session, 'momo_same');
            if (/\bcash\b/i.test(msgL)) return press(session, 'pay_cash');
            const momoChoices = [
                { id: 'momo_same', title: 'Same as WhatsApp' },
                { id: 'momo_diff', title: 'Different number' }
            ];
            if (isQuestion(msgTrimmed)) return answerThenReprompt(session, msgTrimmed, fromNumber, "What's your MoMo number?", momoChoices);
            reply = "What's your MoMo number? You can also type it, e.g. 0241234567.";
            buttons = momoChoices;
            break;
        }

        // ═══════════════════════════════════════════════════════════
        // MOMO NUMBER INPUT
        // ═══════════════════════════════════════════════════════════

        case PHASES.MOMO_NUMBER_INPUT: {
            if (session.replacing_momo_for_order) {
                if (!validateGhanaianPhone(msgTrimmed)) {
                    reply = "Please enter a valid Ghanaian number (e.g. 0241234567)";
                    break;
                }

                const oid = session.replacing_momo_for_order;
                const net = detectNetwork(msgTrimmed);
                const networkLower = (net || '').toLowerCase() || null;

                await supabase
                    .from('orders')
                    .update({
                        momo_number: msgTrimmed,
                        momo_network: networkLower
                    })
                    .eq('id', oid);

                session.momo_number = msgTrimmed;
                session.replacing_momo_for_order = null;

                await triggerKoraIfMomo(oid);

                const { data: sessRows } = await supabase
                    .from('customer_sessions')
                    .select('phase, pending_order_id')
                    .eq('customer_phone', fromNumber)
                    .order('created_at', { ascending: false })
                    .limit(1);

                if (sessRows && sessRows[0]) {
                    session.phase = sessRows[0].phase;
                    session.pending_order_id = sessRows[0].pending_order_id;
                }

                if (session.phase === PHASES.AWAITING_MOMO_OTP) {
                    reply = '🔐 Enter the OTP sent to your MoMo number here to complete payment.';
                } else {
                    reply = null;
                }
                break;
            }

            const esc = await checkoutEscape(session, msgTrimmed, fromNumber);
            if (esc) return esc;

            if (!validateGhanaianPhone(msgTrimmed)) {
                reply = "Please enter a valid Ghanaian number (e.g. 0241234567)";
                break;
            }

            session.momo_number = msgTrimmed;

            setPhase(session, PHASES.CONTACT_PHONE);
            reply = "What number should we call you on?";
            buttons = contactButtons(session);
            break;
        }

        // ═══════════════════════════════════════════════════════════
        // CONTACT PHONE — buttons were shown, but the customer may type
        // ═══════════════════════════════════════════════════════════

        case PHASES.CONTACT_PHONE: {
            const esc = await checkoutEscape(session, msgTrimmed, fromNumber);
            if (esc) return esc;
            const phone = findPhone(msgTrimmed);
            if (phone && phone.valid) return finishWithContact(session, phone.number);
            if (phone) {
                reply = "Please enter a valid Ghanaian number (e.g. 0241234567)";
                break;
            }
            if (OTHER_NUMBER.test(msgTrimmed)) return press(session, 'contact_diff');
            if (/\bmomo\b/i.test(msgL) && session.momo_number) return press(session, 'contact_same_momo');
            if (SAME_NUMBER.test(msgTrimmed)) return press(session, 'contact_same_wa');
            if (isQuestion(msgTrimmed)) return answerThenReprompt(session, msgTrimmed, fromNumber, 'What number should we call you on?', contactButtons(session));
            reply = 'What number should we call you on? You can also type it, e.g. 0241234567.';
            buttons = contactButtons(session);
            break;
        }

        // ═══════════════════════════════════════════════════════════
        // CONTACT PHONE INPUT
        // ═══════════════════════════════════════════════════════════

        case PHASES.CONTACT_PHONE_INPUT: {
            const esc = await checkoutEscape(session, msgTrimmed, fromNumber);
            if (esc) return esc;
            if (!validateGhanaianPhone(msgTrimmed)) {
                reply = "Please enter a valid Ghanaian number.";
                break;
            }
            return finishWithContact(session, msgTrimmed);
        }

        // ═══════════════════════════════════════════════════════════
        // VENDOR ACCEPTED A MOMO ORDER — customer confirms payment
        // ═══════════════════════════════════════════════════════════

        case PHASES.AWAITING_MOMO_CONFIRM: {
            const phone = findPhone(msgTrimmed);
            if (phone && phone.valid && session.pending_order_id) {
                session.replacing_momo_for_order = session.pending_order_id;
                session.pending_order_id = null;
                setPhase(session, PHASES.MOMO_NUMBER_INPUT);
                return handleActivePhase(session, phone.number, fromNumber);
            }
            if (/\b(different|another|other|change)\b/i.test(msgL)) return press(session, 'momo_pay_use_different');
            if (isAffirmative(msgTrimmed) || /\b(send|pay)\b/i.test(msgL)) return press(session, 'momo_pay_confirm_yes');
            const confirmButtons = [
                { id: 'momo_pay_confirm_yes', title: 'Yes, send prompt' },
                { id: 'momo_pay_use_different', title: 'Use different number' }
            ];
            if (isQuestion(msgTrimmed)) return answerThenReprompt(session, msgTrimmed, fromNumber, 'Ready to pay with MoMo?', confirmButtons);
            reply = 'Your order is confirmed. Ready to pay with MoMo? Tap *Yes, send prompt*, or type a different MoMo number.';
            buttons = confirmButtons;
            break;
        }

        case PHASES.AWAITING_MOMO_OTP: {
            const otp = msgTrimmed.replace(/\D/g, '');

            if (!otp || otp.length < 4) {
                reply = "Please enter the OTP sent to your MoMo number.";
                break;
            }

            const orderId = session.pending_order_id;
            if (!orderId) {
                reply = "Sorry, I couldn't find your order. Please contact support.";
                setPhase(session, PHASES.IDLE);
                break;
            }

            const { data: order } = await supabase
                .from('orders')
                .select('kora_transaction_ref')
                .eq('id', orderId)
                .single();

            if (!order?.kora_transaction_ref) {
                reply = "Sorry, something went wrong. Please contact support.";
                setPhase(session, PHASES.IDLE);
                break;
            }

            try {
                const authorizeResponse = await axios.post(
                    'https://api.korapay.com/merchant/api/v1/charges/mobile-money/authorize',
                    {
                        reference: order.kora_transaction_ref,
                        token: otp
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

                session.pending_order_id = null;
                setPhase(session, PHASES.ORDER_PLACED);

                if (newAuthModel === 'STK_PROMPT') {
                    reply = "✅ OTP accepted! A payment prompt has been sent to your MoMo. Please enter your PIN to complete payment 🙏";
                } else {
                    reply = "✅ OTP submitted! Your payment is being processed 🙏";
                }
            } catch (e) {
                console.error('[active-phase] OTP authorize error:', e.message);
                reply = "❌ That OTP didn't work. Please check and try again, or reply 'cancel' to skip payment.";
            }
            break;
        }

        // ═══════════════════════════════════════════════════════════
        // NAME — used when the WhatsApp sign-up form could not be sent
        // ═══════════════════════════════════════════════════════════

        case PHASES.REGISTRATION_NAME: {
            const esc = await checkoutEscape(session, msgTrimmed, fromNumber);
            if (esc) return esc;
            const name = msgTrimmed.replace(/^(my name is|my name's|i am|i'm|im|name:?|it's|its)\s+/i, '').replace(/[.!]+$/, '').trim();
            if (!/^[\p{L}][\p{L} .'-]{1,59}$/u.test(name) || name.split(/\s+/).length > 5) {
                reply = "Please type your name (e.g. Ama Mensah).";
                break;
            }
            const firstName = name.split(/\s+/)[0];
            await supabase.from('customers').upsert({
                phone: fromNumber,
                full_name: name,
                first_name: firstName,
                registered_at: new Date().toISOString()
            }, { onConflict: 'phone' });
            session.customer_name = name;
            session.customer_first_name = firstName;
            session.pre_registration_phase = null;
            setPhase(session, PHASES.CHECKOUT_CONFIRM);
            reply = `Welcome, ${firstName}! 🎉\n\nOrder summary:\n${buildCartSummary(session.cart)}\n\nLooks good?`;
            buttons = [
                { id: 'confirm_order', title: 'Confirm Order' },
                { id: 'change_items', title: 'Change Items' },
                { id: 'cancel_order', title: 'Cancel' }
            ];
            break;
        }

        // Deprecated — replaced by WhatsApp Flow. Passthrough if somehow reached.
        case PHASES.REGISTRATION_EMAIL:
            return passthrough(session);

        // ═══════════════════════════════════════════════════════════
        // OUT OF STOCK PREFERENCE (shops with a substitution step)
        // ═══════════════════════════════════════════════════════════

        case PHASES.SUBSTITUTION: {
            const esc = await checkoutEscape(session, msgTrimmed, fromNumber);
            if (esc) return esc;
            if (/\b(similar|replace|substitute|swap|any|another brand|alternative)\b/i.test(msgL) || isAffirmative(msgTrimmed)) return press(session, 'sub_similar');
            if (/\b(skip|leave|remove|dont|don't|no need)\b/i.test(msgL) || isNegative(msgTrimmed)) return press(session, 'sub_skip');
            if (/\b(call|phone|ring|ask me)\b/i.test(msgL)) return press(session, 'sub_call');
            const subButtons = substitutionButtons();
            if (isQuestion(msgTrimmed)) return answerThenReprompt(session, msgTrimmed, fromNumber, 'If an item is out of stock, what should we do?', subButtons);
            reply = 'If an item is out of stock, what should we do?';
            buttons = subButtons;
            break;
        }

        // ORDER_PLACED and anything unexpected: handle as normal browsing.
        default: {
            console.log(`[active-phase] Phase ${phase} — passing to idle_browsing`);
            setPhase(session, PHASES.BROWSING);
            return passthrough(session);
        }
    }

    return { reply, buttons, session };
}

module.exports = {
    handleActivePhase
};
