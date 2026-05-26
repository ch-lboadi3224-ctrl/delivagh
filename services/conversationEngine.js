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
const { processMessage } = require('./ai');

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
            await sendMenuList(fromNumber, matchedBiz.business_name);
            return '';
        }
        
        // No match found - show business selection
        return await handleBusinessSelection(fromNumber, message);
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
                    const total = calculateCartTotal(session.cart);
                    return `Welcome, ${firstName}! 🎉\n\nOrder summary:\n${summary}\n\nLooks good?`;
                }
                
                // Check if cart has items — if so, trigger checkout directly
            if (session.cart && session.cart.length > 0) {
                const { handleButtonPayload } = require('./buttonHandler');
                const checkoutResult = await handleButtonPayload(session, 'ai_btn_0_checkout', fromNumber);
                if (checkoutResult.reply) return checkoutResult.reply;
                if (checkoutResult.buttons) {
                    const { sendInteractiveButtons } = require('./whatsappHelpers');
                    await sendInteractiveButtons(fromNumber, checkoutResult.buttonText || checkoutResult.reply, checkoutResult.buttons);
                    return '';
                }
            }
            return `Welcome, ${firstName}! 🎉 Your account is created. Type *menu* to start ordering!`;
            }
            
            session.phase = PHASES.BROWSING;
            await saveSession(session);
            
            // Check if cart has items — if so, trigger checkout directly
        if (session.cart && session.cart.length > 0) {
            const { handleButtonPayload } = require('./buttonHandler');
            const checkoutResult = await handleButtonPayload(session, 'ai_btn_0_checkout', fromNumber);
            if (checkoutResult.reply) return checkoutResult.reply;
            if (checkoutResult.buttons) {
                const { sendInteractiveButtons } = require('./whatsappHelpers');
                await sendInteractiveButtons(fromNumber, checkoutResult.buttonText || checkoutResult.reply, checkoutResult.buttons);
                return '';
            }
        }
        return `Welcome, ${firstName}! 🎉 Your account is created. Type *menu* to start ordering!`;
        } catch (e) {
            console.error('[flow_register] Error:', e.message);
            return '';
        }
    }

    // Route message through phase machine
    const route = await routeMessage(session, message);
    
    console.log(`[conversation] Routed to handler: ${route.handler}`);
    
    let result = null;
    
    switch (route.handler) {
        case 'button':
            result = await handleButtonPayload(session, message, fromNumber);
            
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
            
        case 'idle_browsing': {
            // Intercept delivery type text input when in DELIVERY_TYPE phase
            if (session.phase === PHASES.DELIVERY_TYPE) {
                const msgL = message.toLowerCase().trim();
                const isPickup = msgL.includes('pickup') || msgL.includes('pick up') || msgL === 'pickup' || msgL === '1';
                const isDelivery = msgL.includes('delivery') || msgL.includes('deliver') || msgL === '2';
                
                if (isPickup) {
                    result = await handleButtonPayload(session, 'ai_btn_0_pickup', fromNumber);
                    break;
                }
                if (isDelivery) {
                    result = await handleButtonPayload(session, 'ai_btn_0_delivery', fromNumber);
                    break;
                }
            }
            result = await handleIdleBrowsing(session, message, fromNumber);
            break;
        }
            
        default:
            result = { reply: "Sorry, something went wrong. Please try again.", buttons: null, session };
    }
    
    const sess = result.session || session;
    
    if (result.reply === '[RESET_TO_BUSINESS_SELECTION]') {
        return await handleBusinessSelection(fromNumber, 'hi');
    }
    
    if (result.reply === '[SEND_MENU]') {
        await saveSession(sess);
        if (result.cartCleared) {
            await sendWhatsApp(fromNumber, "🗑️ Cart cleared! Select new items from the menu below.");
        }
        await sendMenuList(fromNumber, sess.business_name);
        return '';
    }
    
    if (result.reply === '[INTERACTIVE_SENT]') {
        await saveSession(sess);
        return '';
    }
    
    await saveSession(sess);
    
    if (result.buttons && result.buttons.length > 0) {
        const buttonHeader = result.buttonText != null && result.buttonText !== '' ? result.buttonText : result.reply;
        if (buttonHeader == null || buttonHeader === '') {
            console.error('[conversation] Interactive buttons missing header text');
            return '';
        }
        const sent = await sendInteractiveButtons(fromNumber, buttonHeader, result.buttons);
        
        if (!sent) {
            sess.awaiting_text_choice = true;
            sess.text_choice_options = result.buttons;
            await saveSession(sess);
            
            return buildNumberedTextList(buttonHeader, result.buttons);
        }
        
        return '';
    }
    
    if (result.reply) {
        return result.reply;
    }
    
    return '';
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
    return await handleButtonPayload(session, buttonPayload, session.phone_number);
}

/**
 * Handle idle/browsing phase
 */
async function handleIdleBrowsing(session, message, fromNumber) {
    const msgLower = message.toLowerCase().trim();
    
    // ═══════════════════════════════════════════════════════════
    // NAME COLLECTION (new customer at vendor — no prior order name)
    // ═══════════════════════════════════════════════════════════
    
    if (!session.customer_name || !String(session.customer_name).trim()) {
        // No name yet — let them browse freely, name captured at checkout via Flow
        // Fall through to normal routing
    }
    
    // ═══════════════════════════════════════════════════════════
    // SMART RESET
    // ═══════════════════════════════════════════════════════════
    
    if (msgLower === 'hi' || msgLower === 'hello' || msgLower === 'start') {
        // Check for recent activity
        const recentActivityCutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
        
        const { data: recentOrders } = await supabase
            .from('orders')
            .select('id, created_at')
            .eq('customer_phone', fromNumber)
            .gte('created_at', recentActivityCutoff)
            .limit(1);
        
        if (recentOrders && recentOrders.length > 0) {
            // Recent activity - treat as greeting
            return {
                reply: `Hey! 👋 Your order is on the way. Anything else I can help with?`,
                buttons: null,
                session
            };
        }
        
        // No recent activity - reset
        await resetSession(fromNumber);
        return { reply: '[RESET_TO_BUSINESS_SELECTION]', buttons: null, session };
    }
    
    // ═══════════════════════════════════════════════════════════
    // MENU COMMAND
    // ═══════════════════════════════════════════════════════════
    
    if (msgLower === 'menu' || msgLower === 'show menu' || msgLower === 'see menu' ||
    msgLower.includes('see the menu') || msgLower.includes('show the menu') ||
    msgLower.includes('let me see') || msgLower.includes('check menu') ||
    msgLower.includes('check our menu') || msgLower.includes('view menu') ||
    msgLower === 'food' || msgLower === 'what do you have') {
        setPhase(session, PHASES.BROWSING);
        return { reply: '[SEND_MENU]', buttons: null, session };
    }
    
    // ═══════════════════════════════════════════════════════════
    // STATUS COMMAND
    // ═══════════════════════════════════════════════════════════
    
    if (/^status$/i.test(msgLower)) {
        const { data: orders } = await supabase
            .from('orders')
            .select('id, status, items, total_amount, created_at')
            .eq('customer_phone', fromNumber)
            .eq('business_name', session.business_name)
            .in('status', ['pending', 'confirmed', 'preparing', 'ready'])
            .order('created_at', { ascending: false })
            .limit(1);
        
        if (orders && orders.length > 0) {
            const o = orders[0];
            return {
                reply: `📦 Order Status: *${o.status.toUpperCase()}*\n\n${o.items}\nTotal: GHS ${o.total_amount}\n\nWe'll notify you when it's ready!`,
                buttons: null,
                session
            };
        }
        
        return {
            reply: "You have no active orders right now. Type *menu* to order!",
            buttons: null,
            session
        };
    }
    
    // ═══════════════════════════════════════════════════════════
    // CHECKOUT COMMAND
    // ═══════════════════════════════════════════════════════════
    
    const checkoutIntent = msgLower === 'checkout' || msgLower === 'done' || msgLower === 'order' || msgLower === 'place order' ||
        msgLower.includes('checkout') || msgLower.includes('check out') || msgLower.includes('place order') || msgLower.includes("that's all") || msgLower.includes('thats all');

    if (checkoutIntent) {
        // Check if cart is empty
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
                const { sendRegistrationFlow } = require('./whatsappHelpers');
                const sent = await sendRegistrationFlow(fromNumber, flowId, session.business_name);
                if (sent) {
                    return { reply: '[INTERACTIVE_SENT]', buttons: null, session };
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
        const buttons = [
            { id: 'confirm_order', title: 'Confirm Order' },
            { id: 'change_items', title: 'Change Items' },
            { id: 'cancel_order', title: 'Cancel' }
        ];
        
        return {
            reply: `Order summary:\n${summary}\n\nLooks good?`,
            buttons,
            session
        };
    }
    
    // ═══════════════════════════════════════════════════════════
    // ITEM SELECTION FROM MENU LIST
    // ═══════════════════════════════════════════════════════════
    
    // Check if message looks like an item selection (from interactive list)
    // Format: "item_0_water" or just the item name
    if (message.startsWith('item_') || session.phase === PHASES.BROWSING) {
        // Try to match item from menu
        const { data: menuItems } = await supabase
            .from('menus')
            .select('*')
            .eq('business_name', session.business_name)
            .eq('available', true);
        
        if (menuItems && menuItems.length > 0) {
            // Extract item name from payload or message
            let itemName = message;
            if (message.startsWith('item_')) {
                // Parse: item_0_water → water
                const parts = message.split('_');
                itemName = parts.slice(2).join('_').replace(/_/g, ' ');
            }
            
            // Find matching item (case-insensitive)
            let matchedItem = menuItems.find(m => 
                m.item_name.toLowerCase() === itemName.toLowerCase()
            );
            
                        // Fallback: match by item name (from list reply plain text)
            if (!matchedItem && session.business_name) {
                const msgLower = message.trim().toLowerCase();
                const found = menuItems.find(item =>
                    item.item_name.toLowerCase() === msgLower ||
                    item.item_name.toLowerCase().includes(msgLower) ||
                    msgLower.includes(item.item_name.toLowerCase())
                );
                if (found) {
                    matchedItem = found;
                }
            }

            if (matchedItem) {
                // Store pending item
                session.pending_item = {
                    item_name: matchedItem.item_name,
                    item_price: parseFloat(matchedItem.item_price)
                };

                setPhase(session, PHASES.ITEM_QTY);
                await saveSession(session);

                return {
                    reply: `How many ${matchedItem.item_name} would you like?`,
                    buttons: null,
                    session
                };
            }
        }
    }
    
    // ═══════════════════════════════════════════════════════════
    // AI FALLBACK — natural language understanding (via processMessage)
    // ═══════════════════════════════════════════════════════════
    try {
        const businessName = session.business_name;
        let { data: business } = await supabase
            .from('businesses')
            .select('*')
            .eq('name', businessName)
            .maybeSingle();
        if (!business) {
            const { data: byBizName } = await supabase
                .from('businesses')
                .select('*')
                .eq('business_name', businessName)
                .maybeSingle();
            business = byBizName;
        }

        const { data: menuItems } = await supabase
            .from('menus')
            .select('*')
            .eq('business_name', businessName)
            .eq('available', true);

        const { data: historyRows } = await supabase
            .from('conversation_history')
            .select('role, content')
            .eq('customer_phone', fromNumber)
            .eq('business_name', businessName)
            .order('created_at', { ascending: true })
            .limit(20);
        const conversationHistory = (historyRows || []).map(h => ({
            role: h.role === 'assistant' ? 'assistant' : 'user',
            content: h.content
        }));

        const currentCart = session.cart || [];
        const customerName = session.customer_name || session.customer_first_name || null;

        const aiResponse = await processMessage(
            message,
            businessName,
            menuItems || [],
            conversationHistory,
            currentCart,
            customerName,
            {
                businessContext: business?.business_context || '',
                botName: business?.bot_name || null,
                botGreeting: business?.bot_greeting || null,
                botPersona: business?.bot_persona || null,
                botSpecialInstructions: business?.bot_special_instructions || null,
            }
        );

        if (aiResponse) {
            console.log('[ai-fallback] AI reply:', aiResponse.substring(0, 80));
            return { reply: aiResponse, buttons: null, session };
        }
    } catch (e) {
        console.error('[ai-fallback] AI error:', e.message);
    }

    return {
        reply: "I didn't quite understand that. Type 'menu' to browse or 'checkout' to complete your order.",
        buttons: null,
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
async function handleBusinessSelection(fromNumber, message) {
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
