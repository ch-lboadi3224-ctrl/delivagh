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
const { checkActiveOrder } = require('./orderHandler');
const { sendInteractiveButtons, sendInteractiveList, buildNumberedTextList, parseTextChoice, sendRegistrationFlow } = require('./whatsappHelpers');
const { sendWhatsApp } = require('./whatsappSend');
const {
    MAX_QTY, findMenuMentions, isModification, isQuestion, isRequest, isPriceQuestion, isAvailabilityQuestion,
    isDeliveryFeeQuestion, isGreeting, isCancel
} = require('./menuMatcher');
const {
    getMenu, recordTurn, askAI, deliveryFeeText, addItemsToCart, appendNote, cartUpdatedReply,
    cancelPrompt, statusReply
} = require('./chatHelpers');
const { tryProcessFeedbackMessage } = require('./feedbackHandler');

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

function isBusinessOpen(settings) {
    if (!settings) return true;
    if (!settings.is_open) return false;
    if (!settings.open_time || !settings.close_time) return true;
    const now = new Date();
    const ghanaTime = new Date(now.toLocaleString('en-US',
        { timeZone: 'Africa/Accra' }));
    const currentMinutes = ghanaTime.getHours() * 60 +
        ghanaTime.getMinutes();
    const [openH, openM] = settings.open_time.split(':').map(Number);
    const [closeH, closeM] = settings.close_time.split(':').map(Number);
    const openMinutes = openH * 60 + openM;
    const closeMinutes = closeH * 60 + closeM;
    if (closeMinutes < openMinutes) {
        return currentMinutes >= openMinutes ||
               currentMinutes < closeMinutes;
    }
    return currentMinutes >= openMinutes &&
           currentMinutes < closeMinutes;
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
            // Still offer repeat order as a follow-up button
            const buttonText = `Welcome back, ${displayName}! 👋\n\nWant the same as last time?\n\n${lastOrderItems}\nTotal: GHS ${lastOrderTotal}`;
            const buttons = [
                { id: 'order_again_yes', title: 'Yes, same order' },
                { id: 'order_again_no', title: 'No, see menu' }
            ];
            const sent = await sendInteractiveButtons(fromNumber, buttonText, buttons);
            if (!sent) {
                const fresh = await loadSession(fromNumber);
                if (fresh) {
                    fresh.awaiting_text_choice = true;
                    fresh.text_choice_options = buttons;
                    await saveSession(fresh);
                    return buildNumberedTextList(buttonText, buttons);
                }
            }
            return '';
        }

        const buttonText = `Welcome back, ${displayName}! 👋\n\nWant the same as last time?\n\n${lastOrderItems}\nTotal: GHS ${lastOrderTotal}`;
        const buttons = [
            { id: 'order_again_yes', title: 'Yes, same order' },
            { id: 'order_again_no', title: 'No, see menu' }
        ];
        const sent = await sendInteractiveButtons(fromNumber, buttonText, buttons);
        if (!sent) {
            const fresh = await loadSession(fromNumber);
            if (fresh) {
                fresh.awaiting_text_choice = true;
                fresh.text_choice_options = buttons;
                await saveSession(fresh);
                return buildNumberedTextList(buttonText, buttons);
            }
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
        const { sendWhatsApp } = require('./whatsappSend');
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
        // New customer - check if they're selecting a business
        const { data: businesses } = await supabase
            .from('registered_businesses')
            .select('*')
            .order('business_name', { ascending: true });
        
        if (!businesses || businesses.length === 0) {
            return "No businesses are currently available. Please try again later.";
        }
        
        // Single registered business: returning users skip the vendor picker
        if (businesses.length === 1) {
            const onlyBiz = businesses[0];
            // Check orders at this specific business
            const { data: prevOrdersSingle } = await supabase
                .from('orders')
                .select('customer_name, items, total_amount')
                .eq('customer_phone', fromNumber)
                .eq('business_name', onlyBiz.business_name)
                .not('customer_name', 'is', null)
                .order('created_at', { ascending: false })
                .limit(1);

            const prevNameSingle = prevOrdersSingle?.[0]?.customer_name || null;

            // Also check customers table — phone may exist from another business
            let resolvedName = prevNameSingle;
            if (!resolvedName) {
                const { data: existingCustomer } = await supabase
                    .from('customers')
                    .select('full_name, first_name')
                    .eq('phone', fromNumber)
                    .maybeSingle();
                resolvedName = existingCustomer?.full_name || existingCustomer?.first_name || null;
            }

            if (resolvedName) {
                console.log('[business-selection] Returning customer (known phone) — skipping registration:', onlyBiz.business_name);
                await resetSession(fromNumber);

                const lastOrderItems = prevOrdersSingle?.[0]?.items ?? null;
                const lastOrderTotal = prevOrdersSingle?.[0]?.total_amount ?? null;

                const { data: bizSettings } = await supabase
                    .from('business_settings')
                    .select('is_open, open_time, close_time')
                    .eq('business_name', onlyBiz.business_name)
                    .maybeSingle();

                if (!isBusinessOpen(bizSettings)) {
                    const openTime = bizSettings?.open_time || '08:00';
                    const closeTime = bizSettings?.close_time || '22:00';
                    await sendWhatsApp(
                        fromNumber,
                        `Sorry, *${onlyBiz.business_name}* is currently closed 🔒\n\nOpening hours: ${openTime} - ${closeTime}\n\nPlease try again during opening hours!`
                    );
                    return '';
                }

                const { error: insertError } = await insertCustomerSessionForBusinessSelection(
                    fromNumber,
                    onlyBiz,
                    resolvedName,
                    lastOrderItems,
                    lastOrderTotal
                );

                if (insertError) {
                    console.error('[business-selection] Session insert error:', insertError.message);
                    return 'Sorry, something went wrong. Please try again.';
                }

                return await sendReturningUserWelcomeAfterBusinessSelect(
                    fromNumber,
                    resolvedName,
                    onlyBiz,
                    lastOrderItems,
                    lastOrderTotal,
                    session
                );
            }

            // New customer — let them browse, registration happens at checkout
            console.log('[business-selection] New customer — creating session and showing menu');
            const { error: insertError } = await insertCustomerSessionForBusinessSelection(
                fromNumber,
                onlyBiz,
                null,
                null,
                null
            );
            if (insertError) {
                console.error('[business-selection] Session insert error:', insertError.message);
                return 'Sorry, something went wrong. Please try again.';
            }
            await sendMenuList(fromNumber, onlyBiz.business_name);
            return '';
        }
        
        // Check if message is a business selection (button payload or plain text)
        let matchedBiz = null;
        
        // CASE 1: Button payload format (≤3 businesses)
        // Format: ai_btn_2_biz_2_mama's_kitchen or biz_2_mama's_kitchen
        if (message.includes('biz_')) {
            const bizMatch = message.match(/biz_\d+_(.+)/);
            if (bizMatch) {
                const businessName = bizMatch[1].replace(/_/g, ' ');
                console.log('[business-selection] Parsed business name from button:', businessName);
                
                matchedBiz = businesses.find(b => 
                    b.business_name.toLowerCase() === businessName.toLowerCase()
                );
            }
        }
        
        // CASE 2: Plain text business name (>3 businesses from interactive list)
        // Format: "Kelewele Hub" or "Mama's Kitchen"
        if (!matchedBiz) {
            const trimmedMessage = message.trim();
            console.log('[business-selection] Checking plain text business name:', trimmedMessage);
            
            matchedBiz = businesses.find(b => 
                b.business_name.toLowerCase() === trimmedMessage.toLowerCase()
            );
            
            if (matchedBiz) {
                console.log('[business-selection] Matched business from plain text:', matchedBiz.business_name);
            }
        }
        
        // If we found a matching business, create session
        if (matchedBiz) {
            // CRITICAL: Delete ALL existing sessions first to prevent old session loading
            console.log('[business-selection] Deleting all existing sessions for', fromNumber);
            await resetSession(fromNumber);
            
            // Check for previous orders to get name and last order
            const { data: prevOrders } = await supabase
                .from('orders')
                .select('customer_name, items, total_amount')
                .eq('customer_phone', fromNumber)
                .eq('business_name', matchedBiz.business_name)
                .not('customer_name', 'is', null)
                .order('created_at', { ascending: false })
                .limit(1);

            const prevName = prevOrders?.[0]?.customer_name || null;

            let resolvedName = prevName;
            if (!resolvedName) {
                const { data: existingCustomer } = await supabase
                    .from('customers')
                    .select('full_name, first_name')
                    .eq('phone', fromNumber)
                    .maybeSingle();
                resolvedName = existingCustomer?.full_name || existingCustomer?.first_name || null;
            }

            if (resolvedName) {
                const lastOrderItems = prevOrders?.[0]?.items ?? null;
                const lastOrderTotal = prevOrders?.[0]?.total_amount ?? null;

                console.log('[business-selection] Creating session for', fromNumber, 'with business', matchedBiz.business_name);

                const { data: bizSettings } = await supabase
                    .from('business_settings')
                    .select('is_open, open_time, close_time')
                    .eq('business_name', matchedBiz.business_name)
                    .maybeSingle();

                if (!isBusinessOpen(bizSettings)) {
                    const openTime = bizSettings?.open_time || '08:00';
                    const closeTime = bizSettings?.close_time || '22:00';
                    await sendWhatsApp(
                        fromNumber,
                        `Sorry, *${matchedBiz.business_name}* is currently closed 🔒\n\nOpening hours: ${openTime} - ${closeTime}\n\nPlease try again during opening hours!`
                    );
                    return '';
                }

                const { error: insertError } = await insertCustomerSessionForBusinessSelection(
                    fromNumber,
                    matchedBiz,
                    resolvedName,
                    lastOrderItems,
                    lastOrderTotal
                );

                if (insertError) {
                    console.error('[business-selection] Session insert error:', insertError.message);
                    return 'Sorry, something went wrong. Please try again.';
                }
                console.log('[business-selection] Session created successfully');

                return await sendReturningUserWelcomeAfterBusinessSelect(
                    fromNumber,
                    resolvedName,
                    matchedBiz,
                    lastOrderItems,
                    lastOrderTotal
                );
            }

            // New customer — let them browse, registration happens at checkout
            console.log('[business-selection] New customer — creating session and showing menu');
            const { error: insertError } = await insertCustomerSessionForBusinessSelection(
                fromNumber,
                matchedBiz,
                null,
                null,
                null
            );
            if (insertError) {
                console.error('[business-selection] Session insert error:', insertError.message);
                return 'Sorry, something went wrong. Please try again.';
            }
            await sendMenuList(fromNumber, matchedBiz.business_name);
            return '';
        }
        
        // No match found - show business selection
        return await handleBusinessSelection(fromNumber);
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
                // Delete any existing session and process as new business selection
                await resetSession(fromNumber);
                
                // Process the business selection
                const idMatch = result.businessSlug.match(/^biz_(\d+)(?:_|$)/);
                if (idMatch) {
                    const bizId = parseInt(idMatch[1], 10);
                    
                    console.log('[business-selection] Looking for business id:', bizId);
                    
                    const { data: biz, error: bizLookupError } = await supabase
                        .from('businesses')
                        .select('id, business_name')
                        .eq('id', bizId)
                        .single();
                    
                    if (bizLookupError || !biz) {
                        return "Sorry, I couldn't find that business. Please try again.";
                    }
                    
                    const matchedBiz = biz;
                    
                    // Check for previous orders
                    const { data: prevOrders } = await supabase
                        .from('orders')
                        .select('customer_name, items, total_amount')
                        .eq('customer_phone', fromNumber)
                        .eq('business_name', matchedBiz.business_name)
                        .not('customer_name', 'is', null)
                        .order('created_at', { ascending: false })
                        .limit(1);

                    const prevName = prevOrders?.[0]?.customer_name || null;

                    let resolvedName = prevName;
                    if (!resolvedName) {
                        const { data: existingCustomer } = await supabase
                            .from('customers')
                            .select('full_name, first_name')
                            .eq('phone', fromNumber)
                            .maybeSingle();
                        resolvedName = existingCustomer?.full_name || existingCustomer?.first_name || null;
                    }

                    if (resolvedName) {
                        const lastOrderItems = prevOrders?.[0]?.items ?? null;
                        const lastOrderTotal = prevOrders?.[0]?.total_amount ?? null;

                        console.log('[business-selection] Creating session for', fromNumber, 'with business', matchedBiz.business_name);

                        const { data: bizSettings } = await supabase
                            .from('business_settings')
                            .select('is_open, open_time, close_time')
                            .eq('business_name', matchedBiz.business_name)
                            .maybeSingle();

                        if (!isBusinessOpen(bizSettings)) {
                            const openTime = bizSettings?.open_time || '08:00';
                            const closeTime = bizSettings?.close_time || '22:00';
                            await sendWhatsApp(
                                fromNumber,
                                `Sorry, *${matchedBiz.business_name}* is currently closed 🔒\n\nOpening hours: ${openTime} - ${closeTime}\n\nPlease try again during opening hours!`
                            );
                            return '';
                        }

                        const { error: insertError } = await insertCustomerSessionForBusinessSelection(
                            fromNumber,
                            matchedBiz,
                            resolvedName,
                            lastOrderItems,
                            lastOrderTotal
                        );

                        if (insertError) {
                            console.error('[business-selection] Session insert error:', insertError.message);
                            return "Sorry, something went wrong. Please try again.";
                        }

                        console.log('[business-selection] Session created successfully');

                        return await sendReturningUserWelcomeAfterBusinessSelect(
                            fromNumber,
                            resolvedName,
                            matchedBiz,
                            lastOrderItems,
                            lastOrderTotal
                        );
                    }

                    // New customer — let them browse, registration happens at checkout
                    console.log('[business-selection] New customer — creating session and showing menu');
                    const { error: insertError } = await insertCustomerSessionForBusinessSelection(
                        fromNumber,
                        matchedBiz,
                        null,
                        null,
                        null
                    );
                    if (insertError) {
                        console.error('[business-selection] Session insert error:', insertError.message);
                        return 'Sorry, something went wrong. Please try again.';
                    }
                    await sendMenuList(fromNumber, matchedBiz.business_name);
                    return '';
                }
                
                return "Sorry, I couldn't find that business. Please try again.";
            }
            break;
            
        case 'text_choice':
            result = await handleTextChoice(session, message);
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
    return tapped ? `[tapped: ${tapped[1].replace(/_/g, ' ')}]` : message;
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
        await sendMenuList(fromNumber, sess.business_name);
        return { text: '', botText: '(sent the menu)' };
    }

    if (result.reply === '[INTERACTIVE_SENT]') {
        await saveSession(sess);
        return { text: '', botText: result.historyText || null };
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
            sess.awaiting_text_choice = true;
            sess.text_choice_options = result.buttons;
            await saveSession(sess);

            return { text: buildNumberedTextList(buttonHeader, result.buttons), botText };
        }

        return { text: '', botText };
    }

    return { text: result.reply || '', botText: result.reply || null };
}

/**
 * Handle text choice (fallback from failed buttons)
 */
async function handleTextChoice(session, message) {
    const options = session.text_choice_options || [];
    const choiceIndex = parseTextChoice(message, options.length);
    
    if (choiceIndex === null) {
        return {
            reply: `Please reply with a number from 1 to ${options.length}.`,
            buttons: null,
            session
        };
    }
    
    // Get the selected option
    const selected = options[choiceIndex];
    
    // Clear awaiting flag
    session.awaiting_text_choice = false;
    session.text_choice_options = null;
    
    // Process as button payload
    const buttonPayload = `ai_btn_0_${selected.id}`;
    return await handleButtonPayload(session, buttonPayload);
}

const MENU_REQUEST = /^(menu|show menu|see menu|view menu|food|what do you have|what do you sell|wetin you get|wetin dey)[\s?!.]*$/;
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
        return { reply: await deliveryFeeText(session.business_name, message), buttons: null, session };
    }

    // ═══════════════════════════════════════════════════════════
    // PLAIN ORDERS: "2 jollof and 1 kelewele", "abeg waakye two"
    // ═══════════════════════════════════════════════════════════

    const plainOrder = mentionsItems && found.unusedNumbers === 0 && !isModification(message) &&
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
    if (mentionsItems && !isQuestion(message) && !isModification(message)) {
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
    const known = resolved.filter(r => r.item);
    const unknown = resolved.filter(r => !r.item).map(r => r.name);
    const unknownNote = unknown.length ? `Sorry, we don't have ${unknown.join(', ')}. ` : '';
    const fallbackReply = intent.reply || "Sorry, I didn't catch that 🙏 Type *menu* to see what we have.";

    switch (intent.action) {
        case 'add': {
            if (known.length === 0) return { reply: unknownNote ? `${unknownNote}Type *menu* to see what we have.` : fallbackReply, buttons: null, session };
            if (known.some(k => k.qty != null && k.qty > MAX_QTY)) {
                return { reply: `We can take up to ${MAX_QTY} per item on WhatsApp. For a bigger order, please call the vendor.`, buttons: null, session };
            }
            const result = addItemsToCart(session, known.map(k => ({ item: k.item, qty: k.qty ?? 1 })), unknownNote ? unknownNote.trim() + '\n\n' : '');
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

    // Check for active order
    const activeOrder = await checkActiveOrder(fromNumber, session.business_name);

    if (activeOrder) {
        const buttons = [
            { id: 'check_status', title: 'Check Status' },
            { id: 'cancel_and_reorder', title: 'Cancel & Reorder' },
            { id: 'keep_order', title: 'Keep My Order' }
        ];

        return {
            reply: "You already have an active order with us!",
            buttons,
            session
        };
    }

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
    const buttons = [
        { id: 'confirm_order', title: 'Confirm Order' },
        { id: 'change_items', title: 'Change Items' },
        { id: 'cancel_order', title: 'Cancel' }
    ];

    return {
        reply: `Order summary:\n${summary}${notes}\n\nLooks good?`,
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
    // Get all registered businesses
    const { data: businesses } = await supabase
        .from('registered_businesses')
        .select('*')
        .order('business_name', { ascending: true });
    
    if (!businesses || businesses.length === 0) {
        return "No businesses are currently available. Please try again later.";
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

/**
 * Send menu list
 */
async function sendMenuList(fromNumber, businessName) {
    const { data: menuItems } = await supabase
        .from('menus')
        .select('*')
        .eq('business_name', businessName)
        .eq('available', true);
    
    if (!menuItems || menuItems.length === 0) {
        await sendWhatsApp(fromNumber, 'No menu items available right now. Please try again later.');
        return;
    }
    
    // Build interactive list sections (max 10 items per section)
    const sections = [];
    const itemsPerSection = 10;
    
    for (let i = 0; i < menuItems.length; i += itemsPerSection) {
        const sectionItems = menuItems.slice(i, i + itemsPerSection);
        const rows = sectionItems.map((item, idx) => {
            const globalIdx = i + idx;
            return {
                id: 'item_' + globalIdx + '_' + item.item_name.replace(/\s+/g, '_').toLowerCase(),
                title: item.item_name.slice(0, 24),
                description: ('GHS ' + parseFloat(item.item_price).toFixed(2) + 
                    (item.item_description ? ' - ' + item.item_description : '')).slice(0, 72)
            };
        });
        
        sections.push({
            title: menuItems.length > itemsPerSection ? 
                'Menu (Part ' + (Math.floor(i / itemsPerSection) + 1) + ')' : 
                'Menu Items',
            rows: rows
        });
    }
    
    const listSent = await sendInteractiveList(
        fromNumber,
        `📋 *${businessName} — Menu*\n\nBrowse our items below and select what you'd like to order!`,
        'View Menu',
        sections
    );
    
    if (!listSent) {
        // Fallback to text menu
        let text = `📋 *${businessName} — Menu*\n\n`;
        menuItems.forEach((item, i) => {
            text += `${i + 1}. ${item.item_name} — GHS ${parseFloat(item.item_price).toFixed(2)}\n`;
            if (item.item_description) text += `   ${item.item_description}\n`;
        });
        text += '\nReply with the item name or number to order.';
        await sendWhatsApp(fromNumber, text);
    }
}

module.exports = {
    processConversation
};
