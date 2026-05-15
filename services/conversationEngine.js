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
const { sendInteractiveButtons, sendInteractiveList, buildNumberedTextList, parseTextChoice } = require('./whatsappHelpers');
const { sendWhatsApp } = require('./whatsappSend');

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
    const sessionPhase = prevName ? PHASES.BROWSING : PHASES.IDLE;
    const firstName = prevFirstName || (prevName ? prevName.split(' ').filter(Boolean)[0] : null);
    return supabase.from('customer_sessions').insert([{
        customer_phone: fromNumber,
        business_name: matchedBiz.business_name,
        customer_name: prevName,
        customer_first_name: firstName,
        phase: sessionPhase,
        cart: [],
        last_order_items: lastOrderItems,
        last_order_total: lastOrderTotal
    }]);
}

/**
 * Open businesses for a vendor context (Flow registration / businessId from metadata).
 */
async function loadOpenBusinessesForVendor(businessId) {
    if (businessId) {
        const { data, error } = await supabase
            .from('businesses')
            .select('id, business_name')
            .eq('registered_business_id', businessId)
            .eq('is_open', true);
        if (!error && data && data.length > 0) {
            return data;
        }
    }
    const { data: registered } = await supabase
        .from('registered_businesses')
        .select('*')
        .order('business_name', { ascending: true });
    if (!registered || registered.length === 0) {
        return [];
    }
    return registered.map((b, i) => ({
        id: b.id != null ? b.id : i,
        business_name: b.business_name
    }));
}

/**
 * WhatsApp Flow registration synthetic message handler.
 */
async function handleFlowRegistration(fromNumber, message, metadata = {}) {
    const payload = message.slice('__FLOW_REGISTER__:'.length);
    const sep = payload.indexOf(':');
    const fullName = (sep >= 0 ? payload.slice(0, sep) : payload).trim();
    const email = (sep >= 0 ? payload.slice(sep + 1) : '').trim();
    const firstName = fullName.split(' ').filter(Boolean)[0] || fullName;
    const businessId = metadata.businessId || metadata.registeredBusinessId || null;

    await supabase.from('customers').upsert({
        phone: fromNumber,
        full_name: fullName,
        first_name: firstName,
        email: email || null,
        registered_at: new Date().toISOString()
    }, { onConflict: 'phone' });

    let session = await loadSession(fromNumber);
    if (!session) {
        session = {
            customer_phone: fromNumber,
            cart: [],
            phase: PHASES.IDLE
        };
    }
    session.customer_name = fullName;
    session.customer_first_name = firstName;

    const businesses = await loadOpenBusinessesForVendor(businessId);

    if (businesses.length === 1) {
        const biz = businesses[0];
        session.business_name = biz.business_name;
        if (biz.id != null) {
            session.business_id = biz.id;
        }
        setPhase(session, PHASES.BROWSING);
        await saveSession(session);
        return `Welcome, ${firstName}! 👋 You're all set.\n\nYou're shopping at *${biz.business_name}*. Type *menu* to see what we have!`;
    }

    if (businesses.length > 1) {
        const bizButtons = businesses.slice(0, 3).map(v => ({
            id: `biz_${v.id}`,
            title: v.business_name.substring(0, 20)
        }));
        await saveSession(session);
        await sendInteractiveButtons(
            fromNumber,
            `Welcome, ${firstName}! 👋 You're all set.\n\nWhich restaurant would you like to order from?`,
            bizButtons
        );
        return '';
    }

    await saveSession(session);
    return `Welcome, ${firstName}! 👋 You're registered with DelivaGH. Type *menu* when you're ready to order!`;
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
    const hasLastOrder =
        lastOrderItems != null &&
        String(lastOrderItems).trim() !== '' &&
        lastOrderTotal != null &&
        String(lastOrderTotal).trim() !== '';

    if (hasLastOrder) {
        const buttonText =
            `Welcome back, ${displayName}! 👋\n\nWant the same as last time?\n\n${lastOrderItems}\nTotal: GHS ${lastOrderTotal}`;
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

    return `Welcome back, ${displayName}! 👋 You selected *${matchedBiz.business_name}*. Type *menu* to see what we have!`;
}

/**
 * Main conversation handler
 */
async function processConversation(fromNumber, message, metadata = {}) {
    console.log(`[conversation] Processing message from ${fromNumber}: ${message}`);
    
    if (message.startsWith('__FLOW_REGISTER__:')) {
        return await handleFlowRegistration(fromNumber, message, metadata);
    }
    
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
            const { data: prevOrdersSingle } = await supabase
                .from('orders')
                .select('customer_name, items, total_amount')
                .eq('customer_phone', fromNumber)
                .eq('business_name', onlyBiz.business_name)
                .not('customer_name', 'is', null)
                .order('created_at', { ascending: false })
                .limit(1);
            
            const prevNameSingle = prevOrdersSingle && prevOrdersSingle.length > 0 ? prevOrdersSingle[0].customer_name : null;
            
            if (prevNameSingle) {
                console.log('[business-selection] Single vendor auto-select for returning user:', onlyBiz.business_name);
                await resetSession(fromNumber);
                
                const lastOrderItems = prevOrdersSingle[0].items ?? null;
                const lastOrderTotal = prevOrdersSingle[0].total_amount ?? null;
                
                const { error: insertError } = await insertCustomerSessionForBusinessSelection(
                    fromNumber,
                    onlyBiz,
                    prevNameSingle,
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
                    prevNameSingle,
                    onlyBiz,
                    lastOrderItems,
                    lastOrderTotal
                );
            }
            
            // New customer — show registration form
            console.log('[business-selection] New customer — showing registration button');
            const { sendInteractiveButtons } = require('./whatsappHelpers');
            const welcomeText = `*Welcome to DelivaGH!* 🚀\n\nYour food, delivered fast.\n\nPlease create an account to start ordering from *${onlyBiz.business_name}* and track your orders.`;
            await sendInteractiveButtons(fromNumber, welcomeText, [
                { id: 'register_new_user', title: 'Create Account' }
            ]);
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
            
            const prevName = prevOrders && prevOrders.length > 0 ? prevOrders[0].customer_name : null;
            
            if (prevName) {
                const lastOrderItems = prevOrders && prevOrders.length > 0 ? prevOrders[0].items : null;
                const lastOrderTotal = prevOrders && prevOrders.length > 0 ? prevOrders[0].total_amount : null;
                
                console.log('[business-selection] Creating session for', fromNumber, 'with business', matchedBiz.business_name);
                
                const { error: insertError } = await insertCustomerSessionForBusinessSelection(
                    fromNumber,
                    matchedBiz,
                    prevName,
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
                    prevName,
                    matchedBiz,
                    lastOrderItems,
                    lastOrderTotal
                );
            }
            
            // New customer — show registration form
            console.log('[business-selection] New customer — showing registration button');
            const welcomeText = `*Welcome to DelivaGH!* 🚀\n\nYour food, delivered fast.\n\nPlease create an account to start ordering from *${matchedBiz.business_name}* and track your orders.`;
            await sendInteractiveButtons(fromNumber, welcomeText, [
                { id: 'register_new_user', title: 'Create Account' }
            ]);
            return '';
        }
        
        // No match found - show business selection
        return await handleBusinessSelection(fromNumber, message);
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
                    
                    const prevName = prevOrders && prevOrders.length > 0 ? prevOrders[0].customer_name : null;
                    
                    if (prevName) {
                        const lastOrderItems = prevOrders && prevOrders.length > 0 ? prevOrders[0].items : null;
                        const lastOrderTotal = prevOrders && prevOrders.length > 0 ? prevOrders[0].total_amount : null;
                        
                        console.log('[business-selection] Creating session for', fromNumber, 'with business', matchedBiz.business_name);
                        
                        const { error: insertError } = await insertCustomerSessionForBusinessSelection(
                            fromNumber,
                            matchedBiz,
                            prevName,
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
                            prevName,
                            matchedBiz,
                            lastOrderItems,
                            lastOrderTotal
                        );
                    }
                    
                    // New customer — show registration form
                    console.log('[business-selection] New customer — showing registration button');
                    const welcomeText = `*Welcome to DelivaGH!* 🚀\n\nYour food, delivered fast.\n\nPlease create an account to start ordering from *${matchedBiz.business_name}* and track your orders.`;
                    await sendInteractiveButtons(fromNumber, welcomeText, [
                        { id: 'register_new_user', title: 'Create Account' }
                    ]);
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
    
    const sess = result.session || session;
    
    if (result.reply === '[RESET_TO_BUSINESS_SELECTION]') {
        return await handleBusinessSelection(fromNumber, 'hi');
    }
    
    if (result.reply === '[SEND_MENU]') {
        await saveSession(sess);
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
        if (msgLower === 'hi' || msgLower === 'hello' || msgLower === 'start') {
            return {
                reply: "What's your name? 😊",
                buttons: null,
                session
            };
        }
        
        const trimmed = message.trim();
        if (trimmed.length > 0) {
            session.customer_name = trimmed;
            session.customer_first_name = trimmed.split(' ').filter(Boolean)[0] || trimmed;
            setPhase(session, PHASES.IDLE);
            return {
                reply: `Nice to meet you, ${greetingDisplayName(session, trimmed)}! 👋\n\nType 'menu' to see what we have!`,
                buttons: null,
                session
            };
        }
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
    
    if (msgLower === 'menu' || msgLower === 'show menu' || msgLower === 'see menu') {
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
    
    if (msgLower === 'checkout' || msgLower === 'done' || msgLower === 'order' || msgLower === 'place order') {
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
            const matchedItem = menuItems.find(m => 
                m.item_name.toLowerCase() === itemName.toLowerCase()
            );
            
            if (matchedItem) {
                // Store pending item
                session.pending_item = {
                    item_name: matchedItem.item_name,
                    item_price: parseFloat(matchedItem.item_price)
                };
                
                setPhase(session, PHASES.ITEM_QTY);
                
                return {
                    reply: `How many ${matchedItem.item_name} would you like?`,
                    buttons: null,
                    session
                };
            }
        }
    }
    
    // ═══════════════════════════════════════════════════════════
    // DEFAULT: AI HANDLES IT
    // ═══════════════════════════════════════════════════════════
    
    // For now, return a simple response
    // TODO: Integrate with AI service for natural language understanding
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
    const { error } = await supabase
        .from('customer_sessions')
        .upsert({
            customer_phone: session.customer_phone,
            business_name: session.business_name,
            phase: session.phase,
            customer_name: session.customer_name,
            customer_first_name: session.customer_first_name != null ? session.customer_first_name : null,
            cart: session.cart,
            delivery_type: session.delivery_type,
            delivery_address: session.delivery_address,
            momo_number: session.momo_number,
            contact_phone: session.contact_phone,
            last_order_items: session.last_order_items,
            last_order_total: session.last_order_total,
            pending_item: session.pending_item || null,
            pending_order_id: session.pending_order_id != null ? session.pending_order_id : null,
            replacing_momo_for_order: session.replacing_momo_for_order != null ? session.replacing_momo_for_order : null
        });
    
    if (error) {
        console.error('[session] Save error:', error.message);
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
