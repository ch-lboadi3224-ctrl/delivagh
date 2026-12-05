/**
 * Conversation Engine - Phase-Based State Machine
 * 
 * This is the main entry point for all message processing.
 * Routes messages through the phase-based state machine.
 */

const supabase = require('./supabase');
const { routeMessage, setPhase, PHASES, buildCartSummary } = require('./phaseRouter');
const { handleButtonPayload } = require('./buttonHandler');
const { handleActivePhase } = require('./activePhaseHandler');
const { checkActiveOrder, shortOrderId, vendorContactLine, isBusinessOpen, closedNotice } = require('./orderHandler');
const { sendInteractiveButtons, sendInteractiveList, buildNumberedTextList, parseTextChoice, sendRegistrationFlow } = require('./whatsappHelpers');
const { sendWhatsApp } = require('./whatsappSend');
const {
    MAX_QTY, findMenuMentions, isModification, isQuestion, isRequest, isPriceQuestion, isAvailabilityQuestion,
    isDeliveryFeeQuestion, isGreeting, isCancel
} = require('./menuMatcher');
const {
    getMenu, getBusiness, recordTurn, askAI, deliveryFeeText, addItemsToCart, appendNote, cartUpdatedReply,
    cancelPrompt, statusReply, cartTotal
} = require('./chatHelpers');
const { tryProcessFeedbackMessage } = require('./feedbackHandler');
const { getProfile } = require('./businessProfile');

/**
 * First name for greetings (session record or full name fallback).
 */
function greetingDisplayName(session, fullName) {
    return session?.customer_first_name
        || (fullName || session?.customer_name || '').split(' ').filter(Boolean)[0]
        || fullName
        || session?.customer_name
        || '';
}

/**
 * Insert a customer session after business selection (shared by flows).
 */
async function insertCustomerSessionForBusinessSelection(fromNumber, matchedBiz, prevName, lastOrderItems, lastOrderTotal, prevFirstName = null) {
    const sessionPhase = PHASES.BROWSING;
    const firstName = prevFirstName || (prevName ? prevName.split(' ').filter(Boolean)[0] : null);
    return supabase.from('customer_sessions').insert([{
        customer_phone: fromNumber,
        business_name: matchedBiz.business_name,
        customer_name: prevName,
        customer_first_name: firstName,
        phase: sessionPhase,
        cart: [],
        last_order_items: lastOrderItems,
        last_order_total: lastOrderTotal,
        greeting_sent: false
    }]);
}

/**
 * When buttons can't be sent, a numbered text list is sent instead; remember
 * the options so a reply like "1" picks the first one.
 */
async function rememberTextChoice(fromNumber, buttons) {
    const fresh = await loadSession(fromNumber);
    if (!fresh) return false;
    fresh.pending_item = { ...(fresh.pending_item || {}), text_choice: buttons };
    await saveSession(fresh);
    return true;
}

/**
 * Returning user after vendor selection: offer repeat last order, or simple welcome.
 */
async function sendReturningUserWelcomeAfterBusinessSelect(fromNumber, prevName, matchedBiz, lastOrderItems, lastOrderTotal, session = null) {
    let nameSession = session;
    if (!nameSession?.customer_first_name) {
        const { data: cust } = await supabase
            .from('customers')
            .select('first_name, full_name')
            .eq('phone', fromNumber)
            .maybeSingle();
        nameSession = {
            customer_first_name: cust?.first_name,
            customer_name: prevName || cust?.full_name
        };
    }
    const displayName = greetingDisplayName(nameSession, prevName);

    const bizName = matchedBiz.business_name || matchedBiz.name;
    const { data: bizConfig } = await supabase
        .from('businesses')
        .select('bot_greeting, bot_name')
        .eq('name', bizName)
        .maybeSingle();

    const hasLastOrder =
        lastOrderItems != null &&
        String(lastOrderItems).trim() !== '' &&
        lastOrderTotal != null &&
        String(lastOrderTotal).trim() !== '';

    if (hasLastOrder) {
        if (bizConfig?.bot_greeting && !session?.greeting_sent) {
            await sendWhatsApp(fromNumber, bizConfig.bot_greeting);
            if (session) session.greeting_sent = true;
        }
        // Offer to repeat the last order
        const buttonText = `Welcome back, ${displayName}! 👋\n\nWant the same as last time?\n\n${lastOrderItems}\nTotal: GHS ${lastOrderTotal}`;
        const buttons = [
            { id: 'order_again_yes', title: 'Yes, same order' },
            { id: 'order_again_no', title: 'No, see menu' }
        ];
        const sent = await sendInteractiveButtons(fromNumber, buttonText, buttons);
        if (!sent && await rememberTextChoice(fromNumber, buttons)) {
            return buildNumberedTextList(buttonText, buttons);
        }
        return '';
    }

    // No last order — use custom greeting if set, otherwise default
    if (bizConfig?.bot_greeting && !session?.greeting_sent) {
        if (session) session.greeting_sent = true;
        return bizConfig.bot_greeting;
    }

    return `Welcome back, ${displayName}! 👋 You selected *${bizName}*. Type *menu* to see what we have!`;
}

/**
 * Registered businesses, alphabetical.
 */
async function listBusinesses() {
    const { data } = await supabase
        .from('registered_businesses')
        .select('*')
        .order('business_name', { ascending: true });
    return data || [];
}

/**
 * The business picked from the picker: a button payload ("ai_btn_0_biz_1_mama_kitchen")
 * or the business name typed out.
 */
function matchBusiness(message, businesses) {
    const fromButton = String(message).match(/biz_\d+_(.+)/);
    const wanted = (fromButton ? fromButton[1].replace(/_/g, ' ') : String(message)).trim().toLowerCase();
    return businesses.find(b => b.business_name.toLowerCase() === wanted) || null;
}

/**
 * Start a conversation with a business: closed check for everyone, then a
 * returning-customer welcome or, for new customers, the menu.
 */
// Returned instead of a reply when the chosen shop runs on the Claude agent;
// services/inboundRouter.js then lets the agent greet the customer.
const AGENT_START = '__AGENT_START__';

async function isAgentBusiness(businessName) {
    const { data } = await supabase
        .from('businesses')
        .select('ai_engine')
        .eq('name', businessName)
        .maybeSingle();
    return data?.ai_engine === 'agent';
}

async function startWithBusiness(fromNumber, biz) {
    const businessName = biz.business_name;
    await resetSession(fromNumber);

    if (await isAgentBusiness(businessName)) {
        const { data: cust } = await supabase.from('customers').select('full_name, first_name').eq('phone', fromNumber).maybeSingle();
        const { error } = await insertCustomerSessionForBusinessSelection(fromNumber, biz, cust?.full_name || null, null, null, cust?.first_name || null);
        if (error) return 'Sorry, something went wrong. Please try again.';
        return AGENT_START;
    }

    // Previous order at this business gives the name and the "same again" offer
    const { data: prevOrders } = await supabase
        .from('orders')
        .select('customer_name, items, total_amount')
        .eq('customer_phone', fromNumber)
        .eq('business_name', businessName)
        .not('customer_name', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1);

    let resolvedName = prevOrders?.[0]?.customer_name || null;
    if (!resolvedName) {
        // Phone may be known from another business
        const { data: existingCustomer } = await supabase
            .from('customers')
            .select('full_name, first_name')
            .eq('phone', fromNumber)
            .maybeSingle();
        resolvedName = existingCustomer?.full_name || existingCustomer?.first_name || null;
    }

    const { data: bizSettings } = await supabase
        .from('business_settings')
        .select('is_open, open_time, close_time')
        .eq('business_name', businessName)
        .maybeSingle();

    if (!isBusinessOpen(bizSettings)) {
        const openTime = bizSettings?.open_time || '08:00';
        const closeTime = bizSettings?.close_time || '22:00';
        await sendWhatsApp(
            fromNumber,
            `Sorry, *${businessName}* is currently closed 🔒\n\nOpening hours: ${openTime} - ${closeTime}\n\nPlease try again during opening hours!`
        );
        return '';
    }

    const lastOrderItems = prevOrders?.[0]?.items ?? null;
    const lastOrderTotal = prevOrders?.[0]?.total_amount ?? null;

    const { error: insertError } = await insertCustomerSessionForBusinessSelection(
        fromNumber,
        biz,
        resolvedName,
        resolvedName ? lastOrderItems : null,
        resolvedName ? lastOrderTotal : null
    );
    if (insertError) {
        console.error('[business-selection] Session insert error:', insertError.message);
        return 'Sorry, something went wrong. Please try again.';
    }

    if (resolvedName) {
        console.log('[business-selection] Returning customer:', businessName);
        return await sendReturningUserWelcomeAfterBusinessSelect(fromNumber, resolvedName, biz, lastOrderItems, lastOrderTotal);
    }

    // New customer — let them browse, registration happens at checkout
    console.log('[business-selection] New customer — showing menu:', businessName);
    await sendMenuList(fromNumber, businessName);
    return '';
}

/**
 * Main conversation handler
 */
async function processConversation(fromNumber, message, metadata = {}) {
    const { data: botSettings } = await supabase
        .from('bot_settings')
        .select('bot_active, offline_message')
        .eq('id', 1)
        .maybeSingle();

    if (botSettings && botSettings.bot_active === false) {
        const offlineMsg = botSettings.offline_message || 'Sorry, we are currently unavailable. Please try again later. 🙏';
        console.log('[bot-switch] Bot is OFF — sending offline message to', fromNumber);
        await sendWhatsApp(fromNumber, offlineMsg);
        return '';
    }

    console.log(`[conversation] Processing message from ${fromNumber}: ${message}`);

    // Load or create session
    let session = await loadSession(fromNumber);

    console.log(`[conversation] Session loaded:`, session ? `phase=${session.phase}, business=${session.business_name}` : 'null');

    // Reply to a post-delivery rating question ("5") or its follow-up comment.
    if (typeof message === 'string' && !message.startsWith('ai_btn_') && !message.startsWith('{')) {
        const feedbackReply = await tryProcessFeedbackMessage(message, fromNumber, session?.business_name || null);
        if (feedbackReply) return feedbackReply;
    }

    if (!session) {
        const businesses = await listBusinesses();
        if (businesses.length === 0) {
            return "No businesses are currently available. Please try again later.";
        }
        // One business: no picker. Several: the message may be the choice.
        const biz = businesses.length === 1 ? businesses[0] : matchBusiness(message, businesses);
        if (biz) return startWithBusiness(fromNumber, biz);
        return await handleBusinessSelection(fromNumber);
    }

    // A reply to a numbered list sent because buttons could not be shown
    const textChoice = session.pending_item?.text_choice;
    if (textChoice) {
        const rest = { ...session.pending_item };
        delete rest.text_choice;
        session.pending_item = Object.keys(rest).length ? rest : null;
        const idx = parseTextChoice(message, textChoice.length);
        if (idx !== null) message = 'ai_btn_0_' + textChoice[idx].id;
    }

    // A button label typed out ("no thanks") works like tapping that button
    const lastButtons = session.pending_item?.last_buttons;
    if (lastButtons) {
        const rest = { ...session.pending_item };
        delete rest.last_buttons;
        session.pending_item = Object.keys(rest).length ? rest : null;
        const norm = t => String(t).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
        const typed = typeof message === 'string' ? norm(message) : '';
        // Only labels of 2+ words: single words ("cancel", "pickup") have their own handling
        const hit = typed.includes(' ') && !message.startsWith('ai_btn_') && lastButtons.find(b => norm(b.title) === typed);
        if (hit) message = 'ai_btn_0_' + hit.id;
    }

    // Handle WhatsApp Flow registration completion
    if (metadata.type === 'flow_register' || (typeof message === 'string' && message.startsWith('{"type":"flow_register"'))) {
        try {
            const parsed = typeof message === 'string' ? JSON.parse(message) : message;
            const { name, email } = parsed;
            console.log('[flow_register] Received:', { name, email });

            if (!session) {
                console.log('[flow_register] No session — skipping');
                return '';
            }
            if (!name || name.trim() === '') {
                // Name was empty — re-send the flow
                await sendRegistrationFlow(fromNumber, process.env.WHATSAPP_FLOW_ID, session.business_name);
                return '';
            }

            const firstName = name.split(' ').filter(Boolean)[0];

            // Upsert into customers table
            await supabase.from('customers').upsert({
                phone: fromNumber,
                full_name: name,
                first_name: firstName,
                email: email || null,
                registered_at: new Date().toISOString()
            }, { onConflict: 'phone' });

            // Update session
            session.customer_name = name;
            session.customer_first_name = firstName;

            // Restore pre-registration phase if stored
            if (session.pre_registration_phase) {
                session.phase = session.pre_registration_phase;
                session.pre_registration_phase = null;

                await saveSession(session);

                // If they were at checkout, continue the checkout flow
                if (session.phase === PHASES.CHECKOUT_CONFIRM) {
                    const summary = buildCartSummary(session.cart);
                    return `Welcome, ${firstName}! 🎉\n\nOrder summary:\n${summary}\n\nLooks good?`;
                }

                const summary = buildCartSummary(session.cart);
                setPhase(session, PHASES.CHECKOUT_CONFIRM);
                await saveSession(session);
                const confirmText = `Welcome, ${firstName}! 🎉 Account created!\n\nHere's your order:\n\n${summary}\n\nReady to checkout?`;
                await sendInteractiveButtons(fromNumber, confirmText, [
                    { id: 'confirm_checkout', title: 'Yes, checkout' },
                    { id: 'order_again_no', title: 'Edit order' }
                ]);
                return '';
            }

            const summary = buildCartSummary(session.cart);
            setPhase(session, PHASES.CHECKOUT_CONFIRM);
            await saveSession(session);
            const confirmText = `Welcome, ${firstName}! 🎉 Account created!\n\nHere's your order:\n\n${summary}\n\nReady to checkout?`;
            await sendInteractiveButtons(fromNumber, confirmText, [
                { id: 'confirm_checkout', title: 'Yes, checkout' },
                { id: 'order_again_no', title: 'Edit order' }
            ]);
            return '';
        } catch (e) {
            console.error('[flow_register] Error:', e.message);
            return '';
        }
    }

    // Route message through phase machine
    const startedAt = new Date().toISOString();
    const route = await routeMessage(session, message);
    
    console.log(`[conversation] Routed to handler: ${route.handler}`);
    
    let result = null;
    
    switch (route.handler) {
        case 'button':
            result = await handleButtonPayload(session, message);
            
            // Check if it's a business selection
            if (result.reply === '[BUSINESS_SELECTION]' && result.businessSlug) {
                const biz = matchBusiness(result.businessSlug, await listBusinesses());
                if (!biz) return "Sorry, I couldn't find that business. Please try again.";
                return startWithBusiness(fromNumber, biz);
            }
            break;

        case 'active_phase':
            result = await handleActivePhase(session, message, fromNumber);
            if (result.reply === '__PASSTHROUGH__') {
                result = await handleIdleBrowsing(result.session || session, message, fromNumber);
            }
            break;
            
        case 'idle_browsing':
            result = await handleIdleBrowsing(session, message, fromNumber);
            break;

        default:
            result = { reply: "Sorry, something went wrong. Please try again.", buttons: null, session };
    }

    if (result.reply === '[CHECKOUT]') {
        result = await startCheckout(result.session || session, fromNumber);
    }

    const sess = result.session || session;

    if (result.reply === '[START_OVER]') {
        await resetSession(fromNumber);
        return await handleBusinessSelection(fromNumber);
    }

    if (result.reply === '[RESET_TO_BUSINESS_SELECTION]') {
        return await handleBusinessSelection(fromNumber);
    }

    const { text, botText } = await deliverResult(result, sess, fromNumber);
    await recordTurn(fromNumber, sess.business_name, describeIncoming(message), botText, startedAt);
    return text;
}

/**
 * How a customer message is remembered in the chat history.
 */
function describeIncoming(message) {
    const tapped = message.match(/^ai_btn_\d+_(.+)$/);
    if (tapped) return `[tapped: ${tapped[1].replace(/_/g, ' ')}]`;
    const nav = message.match(/^nav:cats?:\d+:?(.*)$/);
    if (nav) return `[opened: ${nav[1] || 'sections'}]`;
    return message;
}

/**
 * Save the session and send the handler's result. Returns the plain-text reply
 * (if any) for the caller to send, and a description of what the bot said.
 */
async function deliverResult(result, sess, fromNumber) {
    if (result.reply === '[SEND_MENU]') {
        await saveSession(sess);
        if (result.cartCleared) {
            await sendWhatsApp(fromNumber, "🗑️ Cart cleared! Select new items from the menu below.");
        }
        const sentMenu = await sendMenuList(fromNumber, sess.business_name);
        return { text: '', botText: sentMenu };
    }

    if (result.reply === '[INTERACTIVE_SENT]') {
        await saveSession(sess);
        return { text: '', botText: result.historyText || null };
    }

    // Remember the buttons, so typing a button's label ("no thanks") works like tapping it
    if (result.buttons && result.buttons.length > 0) {
        sess.pending_item = { ...(sess.pending_item || {}), last_buttons: result.buttons.map(b => ({ id: b.id, title: b.title })) };
    }
    await saveSession(sess);

    if (result.buttons && result.buttons.length > 0) {
        const buttonHeader = result.buttonText != null && result.buttonText !== '' ? result.buttonText : result.reply;
        if (buttonHeader == null || buttonHeader === '') {
            console.error('[conversation] Interactive buttons missing header text');
            return { text: '', botText: null };
        }
        const botText = `${buttonHeader}\n[buttons: ${result.buttons.map(b => b.title).join(' / ')}]`;
        const sent = await sendInteractiveButtons(fromNumber, buttonHeader, result.buttons);

        if (!sent) {
            sess.pending_item = { ...(sess.pending_item || {}), text_choice: result.buttons };
            await saveSession(sess);

            return { text: buildNumberedTextList(buttonHeader, result.buttons), botText };
        }

        return { text: '', botText };
    }

    return { text: result.reply || '', botText: result.reply || null };
}

const MENU_REQUEST = /^(menu|show menu|see menu|view menu|food|products|catalogue|catalog|price list|list|items|what do you have|what do you sell|wetin you get|wetin dey)[\s?!.]*$/;
const STATUS_REQUEST = /^status$|\border status\b|\bwhere('?s| is)? my (order|food)\b|\bwheres my (order|food)\b|\btrack (my )?order\b|\bhow long (will|for) (my )?(order|food)\b/;
const CHECKOUT_REQUEST = /^(checkout|done|order|place order|thats all|that'?s all|that is all|i'?m done|finish)[\s!.]*$|\bcheck ?out\b|\bplace (the |my )?order\b|\bthat'?s all\b|\bthats all\b/;

/**
 * Handle idle/browsing phase
 */
async function handleIdleBrowsing(session, message, fromNumber) {
    const msgLower = message.toLowerCase().trim();
    session.cart = session.cart || [];

    // ═══════════════════════════════════════════════════════════
    // GREETING — keep the cart if there is one, otherwise start fresh
    // ═══════════════════════════════════════════════════════════

    if (isGreeting(msgLower)) {
        if (session.cart.length > 0) {
            const name = greetingDisplayName(session);
            return {
                reply: `Hey${name ? ' ' + name : ''}! 👋 You still have this in your cart:\n\n${buildCartSummary(session.cart)}\n\nWhat would you like to do?`,
                buttons: [
                    { id: 'go_checkout', title: 'Checkout' },
                    { id: 'no_see_menu', title: 'Add more' },
                    { id: 'start_over', title: 'Start over' }
                ],
                session
            };
        }

        const recentActivityCutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
        const { data: recentOrders } = await supabase
            .from('orders')
            .select('id, created_at, status')
            .eq('customer_phone', fromNumber)
            .in('status', ['pending', 'confirmed', 'preparing', 'ready'])
            .gte('created_at', recentActivityCutoff)
            .limit(1);

        if (recentOrders && recentOrders.length > 0) {
            return {
                reply: `Hey! 👋 We've got your order. Reply *status* to check on it, or tell me if you need anything else.`,
                buttons: null,
                session
            };
        }

        await resetSession(fromNumber);
        return { reply: '[RESET_TO_BUSINESS_SELECTION]', buttons: null, session };
    }

    // ═══════════════════════════════════════════════════════════
    // MENU / STATUS / CANCEL / CHECKOUT COMMANDS
    // ═══════════════════════════════════════════════════════════

    if (MENU_REQUEST.test(msgLower) ||
        msgLower.includes('see the menu') || msgLower.includes('show the menu') ||
        msgLower.includes('check menu') || msgLower.includes('check our menu') ||
        msgLower.includes('view menu') || msgLower.includes('your menu') || msgLower.includes('send menu') ||
        (/\bmenu\b/.test(msgLower) && msgLower.split(/\s+/).length <= 6)) {
        setPhase(session, PHASES.BROWSING);
        return { reply: '[SEND_MENU]', buttons: null, session };
    }

    if (STATUS_REQUEST.test(msgLower)) {
        return statusReply(session, fromNumber);
    }

    // Taps on "More" and on a section in the menu list
    const nav = message.match(/^nav:(cats|cat):(\d+):?(.*)$/);
    if (nav) {
        const sent = await sendMenuList(fromNumber, session.business_name,
            nav[1] === 'cat' ? { category: nav[3], page: nav[2] } : { page: nav[2] });
        setPhase(session, PHASES.BROWSING);
        return { reply: '[INTERACTIVE_SENT]', historyText: sent, session };
    }

    if (message.startsWith('📍')) {
        return {
            reply: "Thanks for the location 📍 I'll ask for your delivery address at checkout — share it again then.",
            buttons: null,
            session
        };
    }

    // Only emojis or punctuation: nothing to order from, and the AI would only guess
    if (!/[\p{L}\p{N}]/u.test(message)) {
        return { reply: "😊 Tell me what you'd like (e.g. *2 jollof rice*), or type *menu* to see everything.", buttons: null, session };
    }
    // A number on its own, with no question pending: we don't know what it is for
    if (/^\d+$/.test(message.trim())) {
        return { reply: "2 of what? 😊 Tell me the item too (e.g. *2 jollof rice*), or type *menu* to pick from the list.".replace(/^2/, message.trim()), buttons: null, session };
    }

    const menuItems = await getMenu(session.business_name);
    const found = findMenuMentions(message, menuItems);
    const mentionsItems = found.matches.length > 0 || found.ambiguous.length > 0;

    // "cancel the kelewele" removes one item (handled by the AI below); "cancel" alone cancels the order.
    if (isCancel(message) && !mentionsItems) {
        return cancelPrompt(session, fromNumber);
    }

    if (CHECKOUT_REQUEST.test(msgLower)) {
        return startCheckout(session, fromNumber);
    }

    // ═══════════════════════════════════════════════════════════
    // ITEM PICKED FROM THE MENU LIST
    // ═══════════════════════════════════════════════════════════

    // List replies arrive as the row title (cut to 24 characters) or as item_<n>_<name>.
    const picked = message.startsWith('item_')
        ? message.split('_').slice(2).join(' ').toLowerCase()
        : msgLower;
    const listItem = menuItems.find(m => {
        const name = m.item_name.toLowerCase();
        return name === picked || (picked.length >= 20 && name.startsWith(picked));
    });
    if (listItem) {
        const presetQty = session.pending_item?.choose_qty;
        if (presetQty) return addItemsToCart(session, [{ item: listItem, qty: presetQty }]);
        return askQuantity(session, listItem);
    }

    // A section name typed out ("drinks")
    const sectionName = [...new Set(menuItems.map(m => String(m.category || '').trim()).filter(Boolean))]
        .find(name => name.toLowerCase() === msgLower);
    if (sectionName) {
        const sent = await sendMenuList(fromNumber, session.business_name, { category: sectionName });
        return { reply: '[INTERACTIVE_SENT]', historyText: sent, session };
    }

    // ═══════════════════════════════════════════════════════════
    // QUESTIONS WE CAN ANSWER WITHOUT AI
    // ═══════════════════════════════════════════════════════════

    if (mentionsItems && isPriceQuestion(message)) {
        return priceReply(session, found, false);
    }
    if (mentionsItems && isAvailabilityQuestion(message) && !isRequest(message)) {
        return priceReply(session, found, true);
    }
    if (isDeliveryFeeQuestion(message)) {
        return { reply: await deliveryFeeText(session.business_name, message, session.cart), buttons: null, session };
    }

    // ═══════════════════════════════════════════════════════════
    // PLAIN ORDERS: "2 jollof and 1 kelewele", "abeg waakye two"
    // ═══════════════════════════════════════════════════════════

    // ("sugar" is a product in a grocery shop, so only words outside item names count as changes)
    const plainOrder = mentionsItems && found.unusedNumbers === 0 && !isModification(found.leftoverText) &&
        (isRequest(message) || (found.leftover <= 2 && !isQuestion(message)));
    if (plainOrder) {
        return orderFromMentions(session, found, fromNumber);
    }

    // ═══════════════════════════════════════════════════════════
    // AI — works out what the customer wants; the code applies it
    // ═══════════════════════════════════════════════════════════

    const intent = await askAI(session, message, fromNumber);
    if (intent) {
        return applyIntent(session, intent, menuItems, fromNumber);
    }

    // AI unavailable: fall back to what the text clearly says.
    if (mentionsItems && !isQuestion(message) && !isModification(found.leftoverText)) {
        return orderFromMentions(session, found, fromNumber);
    }

    return {
        reply: "Sorry, I didn't catch that 🙏 Tell me what you'd like (e.g. *2 jollof rice*), or type *menu* to see everything.",
        buttons: null,
        session
    };
}

function askQuantity(session, item) {
    session.pending_item = {
        item_name: item.item_name,
        item_price: parseFloat(item.item_price)
    };
    setPhase(session, PHASES.ITEM_QTY);
    return {
        reply: `How many ${item.item_name} would you like?`,
        buttons: null,
        session
    };
}

/**
 * Turn menu mentions into cart changes, asking only what is still unclear.
 */
async function orderFromMentions(session, found, fromNumber) {
    if (found.ambiguous.length > 0) {
        return askWhichItem(session, found.ambiguous[0], fromNumber);
    }
    if (found.matches.length === 1 && found.matches[0].qty == null) {
        return askQuantity(session, found.matches[0].item);
    }
    const tooMany = found.matches.find(m => m.qty != null && m.qty > MAX_QTY);
    if (tooMany) {
        return {
            reply: `We can take up to ${MAX_QTY} per item on WhatsApp. For a bigger order, please call the vendor.`,
            buttons: null,
            session
        };
    }
    const additions = found.matches.filter(m => m.qty !== 0).map(m => ({ item: m.item, qty: m.qty ?? 1 }));
    if (additions.length === 0) {
        return { reply: "How many would you like? Reply with a number, e.g. *2 jollof rice*.", buttons: null, session };
    }
    return addItemsToCart(session, additions);
}

/**
 * "rice" could be Jollof Rice or Fried Rice: send the options as a list.
 */
async function askWhichItem(session, ambiguous, fromNumber) {
    const options = ambiguous.candidates.slice(0, 10);
    session.pending_item = ambiguous.qty ? { choose_qty: Math.min(ambiguous.qty, MAX_QTY) } : null;
    setPhase(session, PHASES.BROWSING);
    const body = 'Which one would you like?';
    const sent = await sendInteractiveList(fromNumber, body, 'Choose item', [{
        title: 'Matching items',
        rows: options.map((item, i) => ({
            id: 'item_' + i + '_' + item.item_name.replace(/\s+/g, '_').toLowerCase(),
            title: item.item_name.slice(0, 24),
            description: ('GHS ' + parseFloat(item.item_price).toFixed(2)).slice(0, 72)
        }))
    }]);
    const listText = options.map(item => `• ${item.item_name} — GHS ${parseFloat(item.item_price).toFixed(2)}`).join('\n');
    if (sent) return { reply: '[INTERACTIVE_SENT]', historyText: `${body}\n${listText}`, session };
    return { reply: `${body}\n\n${listText}\n\nReply with the full name.`, buttons: null, session };
}

function priceReply(session, found, availability) {
    const items = [...found.matches.map(m => m.item), ...found.ambiguous.flatMap(a => a.candidates)];
    const lines = items.map(item => `${item.item_name} — GHS ${parseFloat(item.item_price).toFixed(2)}`);
    const example = items[0].item_name.toLowerCase();
    return {
        reply: `${availability ? 'Yes, we have it! ' : ''}${lines.join('\n')}\n\nWant some? Just tell me how many, e.g. *2 ${example}*.`,
        buttons: null,
        session
    };
}

/**
 * Apply what the AI understood. Item names are checked against the real menu,
 * so the AI cannot add things that don't exist or change prices.
 */
async function applyIntent(session, intent, menuItems, fromNumber) {
    const resolve = name => {
        const exact = menuItems.find(m => m.item_name.toLowerCase() === String(name).trim().toLowerCase());
        if (exact) return exact;
        const guess = findMenuMentions(name, menuItems);
        return guess.matches.length === 1 && guess.ambiguous.length === 0 ? guess.matches[0].item : null;
    };
    const resolved = intent.items.map(i => ({ item: resolve(i.name), qty: i.qty, name: i.name }));
    // The same item named twice counts once, with the quantities added up
    const known = [];
    for (const r of resolved.filter(x => x.item)) {
        const same = intent.action === 'add' && known.find(k => k.item.item_name === r.item.item_name);
        if (same) same.qty = (same.qty ?? 1) + (r.qty ?? 1);
        else known.push({ ...r });
    }
    const unknown = resolved.filter(r => !r.item).map(r => r.name);
    const unknownNote = unknown.length ? `Sorry, we don't have ${unknown.join(', ')}. ` : '';
    const fallbackReply = intent.reply || "Sorry, I didn't catch that 🙏 Type *menu* to see what we have.";

    switch (intent.action) {
        case 'add': {
            if (known.length === 0) return { reply: unknownNote ? `${unknownNote}Type *menu* to see what we have.` : fallbackReply, buttons: null, session };
            if (known.some(k => k.qty != null && k.qty > MAX_QTY)) {
                return { reply: `We can take up to ${MAX_QTY} per item on WhatsApp. For a bigger order, please call the vendor.`, buttons: null, session };
            }
            // "add 2 sobolo and remove the kelewele": take the removed items out first
            const removed = [];
            for (const r of intent.remove || []) {
                const item = resolve(r.name);
                const idx = item ? session.cart.findIndex(c => c.item_name === item.item_name) : -1;
                if (idx < 0) continue;
                const left = r.qty ? session.cart[idx].quantity - r.qty : 0;
                if (left > 0) session.cart[idx].quantity = left;
                else session.cart.splice(idx, 1);
                removed.push(item.item_name);
            }
            const prefix = (unknownNote ? unknownNote.trim() + '\n\n' : '') + (removed.length ? `Removed ${removed.join(', ')}.\n` : '');
            const result = addItemsToCart(session, known.map(k => ({ item: k.item, qty: k.qty ?? 1 })), prefix);
            if (intent.note) {
                appendNote(session, intent.note);
                result.reply = result.reply.replace('\n\nAny special instructions?', `\n📝 Noted: ${intent.note}\n\nAnything else? Type *checkout* when you're ready.`);
                result.buttons = null;
            }
            return result;
        }

        case 'remove':
        case 'set_quantity': {
            if (known.length === 0) return { reply: unknownNote || "Which item should I change? Here's your cart:\n\n" + buildCartSummary(session.cart), buttons: null, session };
            for (const { item, qty } of known) {
                const idx = session.cart.findIndex(c => c.item_name === item.item_name);
                if (intent.action === 'set_quantity') {
                    const q = Math.min(Math.max(qty ?? 1, 0), MAX_QTY);
                    if (idx >= 0 && q === 0) session.cart.splice(idx, 1);
                    else if (idx >= 0) session.cart[idx].quantity = q;
                    else if (q > 0) session.cart.push({ item_name: item.item_name, item_price: parseFloat(item.item_price), quantity: q });
                } else if (idx >= 0) {
                    const left = qty ? session.cart[idx].quantity - qty : 0;
                    if (left > 0) session.cart[idx].quantity = left;
                    else session.cart.splice(idx, 1);
                }
            }
            setPhase(session, PHASES.BROWSING);
            return cartUpdatedReply(session, `${unknownNote}Updated 🛒`);
        }

        case 'swap': {
            const [from, to] = known;
            const idx = from ? session.cart.findIndex(c => c.item_name === from.item.item_name) : -1;
            if (idx < 0 || !to || to.item.item_name === from.item.item_name) {
                return { reply: unknownNote || "Which item should I change? Here's your cart:\n\n" + buildCartSummary(session.cart), buttons: null, session };
            }
            const qty = Math.min(Math.max(to.qty ?? session.cart[idx].quantity, 1), MAX_QTY);
            session.cart.splice(idx, 1);
            const existing = session.cart.find(c => c.item_name === to.item.item_name);
            if (existing) existing.quantity = Math.min(existing.quantity + qty, MAX_QTY);
            else session.cart.push({ item_name: to.item.item_name, item_price: parseFloat(to.item.item_price), quantity: qty });
            setPhase(session, PHASES.BROWSING);
            return cartUpdatedReply(session, `Changed ${from.item.item_name} to ${qty}x ${to.item.item_name} 🛒`);
        }

        case 'contact_vendor': {
            // Nobody is notified, so drop any sentence promising that someone will act
            const PROMISE = /\b(get (in touch|back)|contact you|reach out|look into|call you|connect|right away|shortly|soon|pass (it|this|that|your|on)|forward|escalat\w*|will (confirm|follow|arrange|refund|fix|sort|make sure)|someone|team member|acknowledge)\b/i;
            const kept = (intent.reply || '').split(/(?<=[.!?])\s+/).filter(s => s && !PROMISE.test(s)).join(' ');
            const contact = await vendorContactLine(session.business_name);
            return { reply: `${kept || 'Sorry about that 🙏'} Only the shop can help with this.\n\n${contact}`, buttons: null, session };
        }

        case 'note': {
            if (!intent.note) return { reply: fallbackReply, buttons: null, session };
            appendNote(session, intent.note);
            return { reply: `Noted 📝 We'll pass that on to ${session.business_name}.\n\nType *checkout* when you're ready.`, buttons: null, session };
        }

        case 'checkout':
            return startCheckout(session, fromNumber);

        case 'show_menu':
            setPhase(session, PHASES.BROWSING);
            return { reply: '[SEND_MENU]', buttons: null, session };

        case 'reorder':
            if (session.last_order_items) return handleButtonPayload(session, 'ai_btn_0_order_again_yes');
            return { reply: "I couldn't find a previous order here. Type *menu* to see what we have.", buttons: null, session };

        case 'cancel':
            return cancelPrompt(session, fromNumber);

        case 'status':
            return statusReply(session, fromNumber);

        default:
            // The AI wanted to promise a follow-up: point the customer to the shop instead
            if (intent.needsVendor) {
                const contact = await vendorContactLine(session.business_name);
                return { reply: `${intent.reply ? intent.reply + '\n\n' : ''}${contact}`, buttons: null, session };
            }
            return { reply: fallbackReply, buttons: null, session };
    }
}

/**
 * Checkout: summary and confirmation, or registration first for new customers.
 */
async function startCheckout(session, fromNumber) {
    if (!session.cart || session.cart.length === 0) {
        return {
            reply: "Your cart is empty! Type 'menu' to browse.",
            buttons: null,
            session
        };
    }

    const closed = await closedNotice(session.business_name);
    if (closed) {
        setPhase(session, PHASES.BROWSING);
        return { reply: closed, buttons: null, session };
    }

    // Minimum order amount set by the vendor
    const business = await getBusiness(session.business_name);
    const minOrder = parseFloat(business?.min_order_amount) || 0;
    const total = cartTotal(session.cart);
    if (minOrder > 0 && total < minOrder) {
        return {
            reply: `The minimum order at *${session.business_name}* is GHS ${minOrder.toFixed(2)}. Your cart is GHS ${total.toFixed(2)} — add GHS ${(minOrder - total).toFixed(2)} more to check out. Type *menu* to add items.`,
            buttons: null,
            session
        };
    }

    // A customer may order again while an earlier order is still active;
    // the summary says so, so the new order is not mistaken for a change to the old one.
    const activeOrder = await checkActiveOrder(fromNumber, session.business_name);

    // Check if customer is registered — trigger Flow if not
    const { data: customer } = await supabase
        .from('customers')
        .select('id')
        .eq('phone', fromNumber)
        .maybeSingle();

    if (!customer) {
        // Store pre-registration phase so we can resume after Flow completes
        session.pre_registration_phase = PHASES.CHECKOUT_CONFIRM;
        await saveSession(session);

        const flowId = process.env.WHATSAPP_FLOW_ID;
        if (flowId) {
            const sent = await sendRegistrationFlow(fromNumber, flowId, session.business_name);
            if (sent) {
                return { reply: '[INTERACTIVE_SENT]', historyText: '(sent the account sign-up form)', buttons: null, session };
            }
        }

        // Fallback: use old registration flow if Flow fails
        setPhase(session, PHASES.REGISTRATION_NAME);
        return {
            reply: "What's your full name? 😊",
            buttons: null,
            session
        };
    }

    // Go to checkout confirm
    setPhase(session, PHASES.CHECKOUT_CONFIRM);

    const summary = buildCartSummary(session.cart);
    const notes = session.special_instructions ? `\n📝 ${session.special_instructions}` : '';
    const separate = activeOrder
        ? `\n\nℹ️ This is a new, separate order. Your order #${shortOrderId(activeOrder)} is still ${activeOrder.status}.`
        : '';
    const buttons = [
        { id: 'confirm_order', title: 'Confirm Order' },
        { id: 'change_items', title: 'Change Items' },
        { id: 'cancel_order', title: 'Cancel' }
    ];

    return {
        reply: `Order summary:\n${summary}${notes}${separate}\n\nLooks good?`,
        buttons,
        session
    };
}

/**
 * Load session from database
 */
async function loadSession(fromNumber) {
    const { data: sessions, error: loadError } = await supabase
        .from('customer_sessions')
        .select('*')
        .eq('customer_phone', fromNumber)
        .order('created_at', { ascending: false })
        .limit(1);
    
    if (loadError) {
        console.error('[session] Load error:', loadError.message);
        return null;
    }
    
    if (!sessions || sessions.length === 0) {
        console.log('[session] No session found for', fromNumber);
        return null;
    }
    
    const session = sessions[0];
    console.log('[session] Loaded session:', {
        phone: session.customer_phone,
        business: session.business_name,
        phase: session.phase,
        created_at: session.created_at
    });
    
    // Ensure cart is array
    if (!session.cart) session.cart = [];
    if (typeof session.cart === 'string') {
        try {
            session.cart = JSON.parse(session.cart);
        } catch (e) {
            session.cart = [];
        }
    }
    
    // Ensure pending_item is object
    if (session.pending_item && typeof session.pending_item === 'string') {
        try {
            session.pending_item = JSON.parse(session.pending_item);
        } catch (e) {
            session.pending_item = null;
        }
    }
    
    // Ensure phase is set
    if (!session.phase) session.phase = PHASES.IDLE;
    
    // Legacy sessions: name_confirm phase removed from router; normalize on load
    if (session.phase === PHASES.NAME_CONFIRM) {
        session.phase = session.customer_name ? PHASES.BROWSING : PHASES.IDLE;
    }
    
    const { data: customerRow } = await supabase
        .from('customers')
        .select('full_name, first_name')
        .eq('phone', fromNumber)
        .maybeSingle();
    
    if (customerRow) {
        if (customerRow.first_name) {
            session.customer_first_name = customerRow.first_name;
        }
        if (customerRow.full_name && !session.customer_name) {
            session.customer_name = customerRow.full_name;
        }
    }
    
    return session;
}

/**
 * Save session to database
 */
async function saveSession(session) {
    if (!session || !session.customer_phone) {
        console.error('[saveSession] Cannot save session — missing customer_phone:', session);
        return;
    }
    
    const { error } = await supabase
        .from('customer_sessions')
        .upsert({
            customer_phone: session.customer_phone,
            business_name: session.business_name || null,
            business_id: session.business_id || null,
            customer_name: session.customer_name || null,
            customer_first_name: session.customer_first_name || null,
            phase: session.phase || PHASES.IDLE,
            cart: session.cart || [],
            pending_item: session.pending_item || null,
            delivery_type: session.delivery_type || null,
            delivery_address: session.delivery_address || null,
            momo_number: session.momo_number || null,
            contact_phone: session.contact_phone || null,
            last_order_items: session.last_order_items || null,
            last_order_total: session.last_order_total || null,
            pending_order_id: session.pending_order_id || null,
            replacing_momo_for_order: session.replacing_momo_for_order || null,
            greeting_sent: session.greeting_sent || false,
            special_instructions: session.special_instructions || null,
        }, { onConflict: 'customer_phone' });
    
    if (error) {
        console.error('[saveSession] Upsert failed:', error.message, error.details);
    } else {
        console.log('[saveSession] Saved session for', session.customer_phone, 'phase:', session.phase);
    }
}

/**
 * Reset session (for "hi" command)
 */
async function resetSession(fromNumber) {
    console.log('[reset] Deleting sessions for', fromNumber);
    
    const { data: deletedSessions, error: sessionError } = await supabase
        .from('customer_sessions')
        .delete()
        .eq('customer_phone', fromNumber)
        .select();
    
    if (sessionError) {
        console.error('[reset] Session delete error:', sessionError.message);
    } else {
        console.log('[reset] Deleted', deletedSessions ? deletedSessions.length : 0, 'session(s)');
    }
    
    await supabase
        .from('conversation_history')
        .delete()
        .eq('customer_phone', fromNumber);
    
    await supabase
        .from('carts')
        .delete()
        .eq('customer_phone', fromNumber);
    
    // Small delay to ensure database operations complete
    await new Promise(resolve => setTimeout(resolve, 100));
    console.log('[reset] Reset complete');
}

/**
 * Handle business selection (no session yet)
 */
async function handleBusinessSelection(fromNumber) {
    const businesses = await listBusinesses();

    if (businesses.length === 0) {
        return "No businesses are currently available. Please try again later.";
    }

    // Only one business: go straight to it
    if (businesses.length === 1) {
        return startWithBusiness(fromNumber, businesses[0]);
    }
    
    // If 3 or fewer businesses, use buttons
    if (businesses.length <= 3) {
        const buttons = businesses.map((biz, i) => ({
            id: 'biz_' + i + '_' + biz.business_name.replace(/\s+/g, '_').toLowerCase(),
            title: biz.business_name.slice(0, 20)
        }));
        
        const buttonsSent = await sendInteractiveButtons(
            fromNumber,
            'Welcome to DelivaGH! 🚀\n\nPlease select a business:',
            buttons
        );
        
        if (buttonsSent) return '';
    }
    
    // If more than 3 businesses, use list
    if (businesses.length > 3) {
        const rows = businesses.map((biz, i) => ({
            id: 'biz_' + i + '_' + biz.business_name.replace(/\s+/g, '_').toLowerCase(),
            title: biz.business_name.slice(0, 24),
            description: (biz.description || '').slice(0, 72)
        }));
        
        const listSent = await sendInteractiveList(
            fromNumber,
            'Welcome to DelivaGH! 🚀\n\nPlease select a business:',
            'Select Business',
            [{ title: 'Available Businesses', rows: rows }]
        );
        
        if (listSent) return '';
    }
    
    // Fallback to text
    let bizList = 'Welcome to DelivaGH! 🚀\n\nPlease select a business:\n\n';
    businesses.forEach((biz, index) => {
        bizList += (index + 1) + '. ' + biz.business_name + '\n';
        if (biz.description) bizList += '   ' + biz.description + '\n';
        bizList += '\n';
    });
    return bizList + 'Reply with the number or name of the business';
}

// A WhatsApp list holds at most 10 rows in total.
const LIST_ROWS = 10;

function groupByCategory(items) {
    const groups = new Map();
    for (const item of items) {
        const category = String(item.category || '').trim() || 'Other';
        if (!groups.has(category)) groups.set(category, []);
        groups.get(category).push(item);
    }
    return groups;
}

function itemRow(item, i) {
    return {
        id: 'item_' + i + '_' + item.item_name.replace(/\s+/g, '_').toLowerCase(),
        title: item.item_name.slice(0, 24),
        description: ('GHS ' + parseFloat(item.item_price).toFixed(2) +
            (item.item_description ? ' - ' + item.item_description : '')).slice(0, 72)
    };
}

/**
 * Up to 10 rows fit; longer lists show 9 and a "More" row that opens the next page.
 */
function pageOf(rows, page, moreId) {
    if (page === 0 && rows.length <= LIST_ROWS) return rows;
    const start = page * (LIST_ROWS - 1);
    const shown = rows.slice(start, start + LIST_ROWS - 1);
    const left = rows.length - (start + shown.length);
    if (left > 0) shown.push({ id: moreId, title: 'More ➡️', description: `${left} more` });
    return shown;
}

/**
 * Send the menu / product list. Small catalogues are one list; bigger ones are
 * browsed by category. Navigation rows carry ids the customer's tap sends back:
 *   nav:cats:<page>              the category list
 *   nav:cat:<page>:<category>    one category's items
 * Returns a short description of what was sent, for the chat history.
 */
async function sendMenuList(fromNumber, businessName, view = {}) {
    const menuItems = await getMenu(businessName);

    if (menuItems.length === 0) {
        await sendWhatsApp(fromNumber, 'No menu items available right now. Please try again later.');
        return '(no items available)';
    }

    const profile = await getProfile(businessName);
    const groups = groupByCategory(menuItems);
    const header = `📋 *${businessName} — ${profile.catalogTitle}*`;
    const page = Math.max(parseInt(view.page, 10) || 0, 0);

    let body;
    let sectionTitle;
    let rows;
    let shownItems = [];
    let described;

    // One list of items: a chosen category, a single category, or a small catalogue
    const category = view.category != null ? view.category
        : groups.size === 1 ? [...groups.keys()][0]
            : null;
    if (category != null || menuItems.length <= LIST_ROWS) {
        const items = category != null && menuItems.length > LIST_ROWS ? (groups.get(category) || []) : menuItems;
        const inCategory = category != null && menuItems.length > LIST_ROWS && groups.size > 1;
        rows = pageOf(items.map(itemRow), page, `nav:cat:${page + 1}:${category ?? ''}`);
        const itemRows = rows.filter(r => !r.id.startsWith('nav:')).length;
        shownItems = items.slice(page * (LIST_ROWS - 1), page * (LIST_ROWS - 1) + itemRows);
        sectionTitle = (inCategory ? category
            : menuItems.length > LIST_ROWS || profile.type !== 'food' ? profile.catalogTitle : 'Menu Items').slice(0, 24);
        body = inCategory
            ? `${header}\n\n*${category}*${page > 0 ? ` (page ${page + 1})` : ''}\n\nPick an item, or type what you need.`
            : `${header}\n\n${profile.menuIntro}`;
        described = inCategory ? `(sent the ${category} list)` : '(sent the menu)';
    } else {
        // Many items in several categories: list the categories first
        const categoryRows = [...groups.entries()].map(([name, items]) => ({
            id: `nav:cat:0:${name}`,
            title: name.slice(0, 24),
            description: `${items.length} item${items.length === 1 ? '' : 's'}`
        }));
        rows = pageOf(categoryRows, page, `nav:cats:${page + 1}`);
        sectionTitle = 'Sections';
        body = `${header}\n\nPick a section, or just type what you need (e.g. *${profile.example}*).`;
        described = `(sent the sections: ${[...groups.keys()].join(', ')})`;
    }

    const listSent = await sendInteractiveList(
        fromNumber,
        body,
        `View ${profile.catalogTitle}`,
        [{ title: sectionTitle, rows }]
    );

    if (!listSent) {
        // Fallback to text, kept well under WhatsApp's message length limit
        let text = `${header}\n\n`;
        const lines = shownItems.length > 0
            ? shownItems.map(item => `• ${item.item_name} — GHS ${parseFloat(item.item_price).toFixed(2)}`)
            : menuItems.map(item => `• ${item.item_name} — GHS ${parseFloat(item.item_price).toFixed(2)}`);
        for (const line of lines) {
            if (text.length + line.length > 3500) { text += '…and more\n'; break; }
            text += line + '\n';
        }
        text += `\nReply with what you'd like, e.g. *${profile.example}*.`;
        await sendWhatsApp(fromNumber, text);
    }
    return described;
}

module.exports = {
    processConversation,
    loadSession,
    saveSession,
    resetSession,
    handleBusinessSelection,
    listBusinesses,
    AGENT_START
};
