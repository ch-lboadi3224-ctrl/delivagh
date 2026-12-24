// Tools the customer-facing Claude agent can call. Every price, total, stock
// level and payment step is decided here in code, never by the model: the model
// picks items by id and the code reads the price from the catalogue.
const supabase = require('../supabase');
const { placeOrder, getActiveOrders, isBusinessOpen, openingHoursText } = require('../orderHandler');
const { alertOwner } = require('../ownerAlerts');
const { sendOrderStatusNotice } = require('../orderNotices');
const { getConversation, setStatus } = require('./conversations');

const MAX_QTY = 50;
const money = n => (Math.round((parseFloat(n) || 0) * 100) / 100).toFixed(2);
const shortId = id => String(id).substring(0, 8).toUpperCase();
const localPhone = p => {
    const d = String(p || '').replace(/\D/g, '');
    return d.startsWith('233') ? '0' + d.slice(3) : d;
};

// ── Tool definitions (JSON schema) ──
const strict = schema => ({ type: 'object', additionalProperties: false, ...schema });

const CUSTOMER_TOOLS = [
    {
        name: 'search_catalogue',
        description: 'Search the business catalogue (products and services) by words in the name, category or description. Use it to find item ids, real prices and stock before adding anything to the cart or quoting a price. An empty query lists everything (up to 40 items).',
        input_schema: strict({
            properties: { query: { type: 'string', description: 'Words to look for, e.g. "jollof", "paracetamol", "red dress". Empty for everything.' } },
            required: ['query'],
        }),
    },
    {
        name: 'add_to_cart',
        description: 'Add a catalogue item to the customer\'s cart, or change its quantity if it is already there. Use the item_id from the catalogue. Returns the updated cart with totals computed by the shop.',
        input_schema: strict({
            properties: {
                item_id: { type: 'string' },
                quantity: { type: 'integer', minimum: 1, maximum: MAX_QTY, description: 'The total quantity wanted (not an increment).' },
                note: { type: 'string', description: 'Size, colour, pepper level or other choice for this item. Empty if none.' },
            },
            required: ['item_id', 'quantity', 'note'],
        }),
    },
    {
        name: 'remove_from_cart',
        description: 'Remove an item from the cart.',
        input_schema: strict({ properties: { item_id: { type: 'string' } }, required: ['item_id'] }),
    },
    {
        name: 'view_cart',
        description: 'Show the cart with prices, delivery fee and total as computed by the shop.',
        input_schema: strict({ properties: {}, required: [] }),
    },
    {
        name: 'checkout',
        description: 'Place the order for everything in the cart. Only call this after the customer has clearly confirmed the items AND told you pickup or delivery (with an address for delivery) AND how they will pay. Returns the order number and the total to tell the customer.',
        input_schema: strict({
            properties: {
                delivery_type: { type: 'string', enum: ['delivery', 'pickup'] },
                delivery_address: { type: 'string', description: 'Required for delivery. Empty for pickup.' },
                payment_method: { type: 'string', enum: ['momo', 'cash'], description: 'momo = mobile money prompt; cash = pay on delivery or pickup.' },
                momo_number: { type: 'string', description: 'MoMo number if different from the WhatsApp number. Empty to use the WhatsApp number.' },
                customer_name: { type: 'string', description: 'The customer\'s name if they gave it. Empty otherwise.' },
                order_note: { type: 'string', description: 'Anything the shop should know (allergies, landmarks, prescription coming). Empty if none.' },
                prescription_confirmed: { type: 'boolean', description: 'Pharmacy only: true when the customer has sent or will send a prescription for prescription-only items.' },
            },
            required: ['delivery_type', 'delivery_address', 'payment_method', 'momo_number', 'customer_name', 'order_note', 'prescription_confirmed'],
        }),
    },
    {
        name: 'check_order_status',
        description: 'Look up the customer\'s current orders at this business and their status.',
        input_schema: strict({ properties: {}, required: [] }),
    },
    {
        name: 'list_available_slots',
        description: 'Every free appointment time for a service on a date. Call it every time before you tell a customer that any time or day is free: opening hours alone do not show what is taken. Offer two or three times that suit them, not the whole list.',
        input_schema: strict({
            properties: {
                service_item_id: { type: 'string' },
                date: { type: 'string', description: 'YYYY-MM-DD (Ghana time).' },
            },
            required: ['service_item_id', 'date'],
        }),
    },
    {
        name: 'book_appointment',
        description: 'Book an appointment for a service at a time returned by list_available_slots, after the customer chose it.',
        input_schema: strict({
            properties: {
                service_item_id: { type: 'string' },
                start: { type: 'string', description: 'YYYY-MM-DD HH:MM (Ghana time, 24h).' },
                customer_name: { type: 'string' },
                notes: { type: 'string', description: 'Empty if none.' },
            },
            required: ['service_item_id', 'start', 'customer_name', 'notes'],
        }),
    },
    {
        name: 'handoff_to_human',
        description: 'Bring in the shop owner: for complaints, refunds, anything you cannot do or answer from the shop\'s information, medical questions beyond the pack, or when the customer asks for a person. The owner is alerted on WhatsApp and the bot stops answering this chat until they hand it back.',
        input_schema: strict({
            properties: {
                kind: { type: 'string', enum: ['complaint', 'question', 'handoff'] },
                summary: { type: 'string', description: 'One or two sentences for the owner: who, what they need, order number if any.' },
            },
            required: ['kind', 'summary'],
        }),
    },
    {
        name: 'switch_business',
        description: 'The customer wants to order from a different business on Delivagh. Clears this chat and shows them the list of businesses.',
        input_schema: strict({ properties: {}, required: [] }),
    },
];

// ── Helpers ──
async function loadCatalogue(businessName) {
    const { data } = await supabase.from('menus').select('*').eq('business_name', businessName);
    return (data || []).filter(i => i.available !== false);
}

function describeItem(i) {
    return {
        item_id: String(i.id),
        name: i.item_name,
        price_ghs: Number(i.item_price),
        type: i.item_type || 'product',
        category: i.category || null,
        description: i.item_description || null,
        in_stock: i.stock == null ? true : i.stock > 0,
        stock_left: i.stock == null ? null : i.stock,
        duration_minutes: i.duration_minutes || null,
        sizes: i.sizes || null,
        prescription_required: !!i.requires_prescription,
    };
}

function searchItems(items, query) {
    const words = String(query || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 1);
    if (!words.length) return items.slice(0, 40);
    const scored = items.map(i => {
        const hay = [i.item_name, i.category, i.item_description, i.sizes].join(' ').toLowerCase();
        const score = words.reduce((s, w) => s + (hay.includes(w) ? (String(i.item_name).toLowerCase().includes(w) ? 3 : 1) : 0), 0);
        return { i, score };
    }).filter(x => x.score > 0);
    return scored.sort((a, b) => b.score - a.score).slice(0, 15).map(x => x.i);
}

async function deliveryFee(businessName) {
    const { data } = await supabase.from('business_settings').select('delivery_fee').eq('business_name', businessName).maybeSingle();
    return parseFloat(data?.delivery_fee) || 0;
}

async function cartView(ctx) {
    const cart = ctx.session.cart || [];
    const subtotal = cart.reduce((s, i) => s + i.item_price * i.quantity, 0);
    const fee = await deliveryFee(ctx.business.name);
    return {
        items: cart.map(i => ({ item_id: i.item_id || null, name: i.item_name, quantity: i.quantity, unit_price_ghs: i.item_price, line_total_ghs: Number(money(i.item_price * i.quantity)), note: i.note || null })),
        subtotal_ghs: Number(money(subtotal)),
        delivery_fee_if_delivery_ghs: fee,
        min_order_ghs: parseFloat(ctx.business.min_order_amount) || 0,
    };
}

async function saveCart(ctx) {
    const { saveSession } = require('../conversationEngine');
    await saveSession(ctx.session);
}

// Minutes since midnight for "HH:MM"
const toMin = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
const pad = n => String(n).padStart(2, '0');
const fmt = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

async function openingWindow(ctx, date) {
    const weekday = new Date(date + 'T12:00:00Z').getUTCDay();
    const { data: rows } = await supabase.from('availability').select('*').eq('business_name', ctx.business.name).eq('weekday', weekday);
    if (rows && rows.length) return rows.map(r => [toMin(r.opens), toMin(r.closes)]);
    const s = ctx.settings || {};
    if (s.is_open === false) return [];
    return [[toMin(s.open_time || '09:00'), toMin(s.close_time || '18:00')]];
}

// ── Handlers ──
const handlers = {
    async search_catalogue(ctx, { query }) {
        const items = await loadCatalogue(ctx.business.name);
        const hits = searchItems(items, query);
        return { results: hits.map(describeItem), note: hits.length ? undefined : 'Nothing matched. Tell the customer honestly and suggest something close from the catalogue.' };
    },

    async add_to_cart(ctx, { item_id, quantity, note }) {
        const items = await loadCatalogue(ctx.business.name);
        const item = items.find(i => String(i.id) === String(item_id));
        if (!item) return { error: 'No item with that id. Search the catalogue again.' };
        if ((item.item_type || 'product') === 'service') return { error: 'That is a service. Use list_available_slots and book_appointment instead.' };
        const qty = Math.max(1, Math.min(MAX_QTY, parseInt(quantity, 10) || 1));
        if (item.stock != null && item.stock < qty) {
            return { error: item.stock > 0 ? `Only ${item.stock} left in stock.` : 'Out of stock.' };
        }
        const cart = ctx.session.cart || [];
        const existing = cart.find(c => String(c.item_id) === String(item.id) || c.item_name === item.item_name);
        if (existing) {
            existing.quantity = qty;
            existing.item_id = String(item.id);
            if (note) existing.note = note;
        } else {
            cart.push({ item_id: String(item.id), item_name: item.item_name, item_price: Number(item.item_price), quantity: qty, ...(note ? { note } : {}) });
        }
        ctx.session.cart = cart;
        await saveCart(ctx);
        return { added: item.item_name, quantity: qty, prescription_required: !!item.requires_prescription, cart: await cartView(ctx) };
    },

    async remove_from_cart(ctx, { item_id }) {
        const before = (ctx.session.cart || []).length;
        ctx.session.cart = (ctx.session.cart || []).filter(c => String(c.item_id) !== String(item_id));
        if (ctx.session.cart.length === before) return { error: 'That item is not in the cart.', cart: await cartView(ctx) };
        await saveCart(ctx);
        return { removed: true, cart: await cartView(ctx) };
    },

    async view_cart(ctx) {
        return await cartView(ctx);
    },

    async checkout(ctx, input) {
        const cart = ctx.session.cart || [];
        if (!cart.length) return { error: 'The cart is empty.' };
        if (input.delivery_type === 'delivery' && !String(input.delivery_address || '').trim()) {
            return { error: 'Ask for the delivery address first.' };
        }
        const subtotal = cart.reduce((s, i) => s + i.item_price * i.quantity, 0);
        const minOrder = parseFloat(ctx.business.min_order_amount) || 0;
        if (minOrder > 0 && subtotal < minOrder) return { error: `Minimum order is GHS ${money(minOrder)}; the cart is GHS ${money(subtotal)}.` };

        // Prices and stock are re-read now, so a stale cart can't be ordered at an old price.
        const items = await loadCatalogue(ctx.business.name);
        for (const c of cart) {
            const item = items.find(i => String(i.id) === String(c.item_id) || i.item_name === c.item_name);
            if (!item) return { error: `${c.item_name} is no longer available. Remove it and tell the customer.` };
            if (item.stock != null && item.stock < c.quantity) return { error: `Only ${item.stock} ${item.item_name} left.` };
            if (item.requires_prescription && !input.prescription_confirmed) {
                return { error: `${item.item_name} needs a prescription. Ask the customer to send a photo of it, then check out with prescription_confirmed true.` };
            }
            c.item_price = Number(item.item_price);
        }

        const notes = [
            ...cart.filter(c => c.note).map(c => `${c.item_name}: ${c.note}`),
            input.order_note || '',
            cart.some(c => items.find(i => String(i.id) === String(c.item_id))?.requires_prescription) ? 'PRESCRIPTION TO BE CHECKED BY PHARMACIST' : '',
        ].filter(Boolean);

        const s = ctx.session;
        s.delivery_type = input.delivery_type;
        s.delivery_address = input.delivery_type === 'delivery' ? input.delivery_address.trim() : null;
        s.momo_number = input.payment_method === 'momo' ? (localPhone(input.momo_number) || localPhone(ctx.customerPhone)) : null;
        s.contact_phone = localPhone(ctx.customerPhone);
        if (input.customer_name) s.customer_name = input.customer_name.trim();
        s.special_instructions = notes.join(' | ') || null;

        const result = await placeOrder(s);
        if (!result.order) return { error: result.reply || 'The shop is not taking orders right now.' };
        const order = result.order;
        await saveCart(ctx);

        // Platform fee and stock, then the owner's alert, after the customer's reply.
        const feePct = ctx.business.transaction_fee_pct == null ? 3 : parseFloat(ctx.business.transaction_fee_pct) || 0;
        await supabase.from('orders').update({ platform_fee: Number(money(order.total_amount * feePct / 100)), source: 'agent' }).eq('id', order.id);
        for (const c of cart) {
            const item = items.find(i => String(i.id) === String(c.item_id));
            if (item && item.stock != null) await supabase.from('menus').update({ stock: Math.max(0, item.stock - c.quantity) }).eq('id', item.id);
        }

        ctx.after.push(async () => {
            if (ctx.business.owner_phone) {
                await alertOwner(ctx.business,
                    `🛎️ New order #${shortId(order.id)} from ${s.customer_name || localPhone(ctx.customerPhone)}\n${order.items}\nTotal GHS ${money(order.total_amount)} · ${order.delivery_type}${order.delivery_address ? ' to ' + order.delivery_address : ''} · ${order.payment_method === 'momo' ? 'MoMo' : 'cash'}` +
                    (order.special_instructions ? `\n📝 ${order.special_instructions}` : '') +
                    (ctx.settings?.auto_accept ? '' : '\n\nAccept it in your Delivagh dashboard.') +
                    '\n\nTo write to this customer, swipe on this message and reply.',
                    { name: 'owner_new_order', params: [ctx.business.name, shortId(order.id), s.customer_name || localPhone(ctx.customerPhone), order.items, money(order.total_amount)] },
                    { customer_phone: ctx.customerPhone, kind: 'order' });
            }
            // Shops with auto-accept confirm at once; MoMo customers then get the "Yes, send prompt" button.
            if (ctx.settings?.auto_accept) {
                await supabase.from('orders').update({ status: 'confirmed' }).eq('id', order.id);
                await sendOrderStatusNotice(order.id, 'confirmed');
            }
        });

        return {
            order_number: shortId(order.id),
            items: order.items,
            total_ghs: Number(money(order.total_amount)),
            delivery_fee_ghs: Number(order.delivery_fee) || 0,
            delivery_type: order.delivery_type,
            payment_method: order.payment_method,
            next_step: order.payment_method === 'momo'
                ? (ctx.settings?.auto_accept ? 'A MoMo payment button follows right after your message.' : 'When the shop accepts, the customer gets a button to send the MoMo prompt.')
                : (ctx.settings?.auto_accept ? 'Order accepted; customer pays on ' + order.delivery_type + '.' : 'The shop will confirm shortly; customer pays on ' + order.delivery_type + '.'),
        };
    },

    async check_order_status(ctx) {
        const orders = await getActiveOrders(ctx.customerPhone, ctx.business.name);
        return { orders: orders.map(o => ({ order_number: shortId(o.id), status: o.status, items: o.items, total_ghs: Number(o.total_amount), paid: o.payment_status === 'paid', delivery_type: o.delivery_type })) };
    },

    async list_available_slots(ctx, { service_item_id, date }) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Date must be YYYY-MM-DD.' };
        const items = await loadCatalogue(ctx.business.name);
        const service = items.find(i => String(i.id) === String(service_item_id));
        if (!service || (service.item_type || 'product') !== 'service') return { error: 'That is not a bookable service.' };
        const duration = service.duration_minutes || 60;
        const windows = await openingWindow(ctx, date);
        const { data: booked } = await supabase.from('bookings').select('starts_at, duration_minutes, status')
            .eq('business_name', ctx.business.name).gte('starts_at', date + 'T00:00:00Z').lt('starts_at', date + 'T23:59:59Z');
        const taken = (booked || []).filter(b => b.status !== 'cancelled').map(b => {
            const d = new Date(b.starts_at);
            const start = d.getUTCHours() * 60 + d.getUTCMinutes(); // Ghana time is UTC
            return [start, start + (b.duration_minutes || 60)];
        });
        const now = new Date();
        const today = now.toISOString().slice(0, 10);
        if (date < today) return { error: 'That date has passed.' };
        const nowMin = date === today ? now.getUTCHours() * 60 + now.getUTCMinutes() + 30 : -1;
        const slots = [];
        for (const [open, close] of windows) {
            for (let t = open; t + duration <= close; t += 30) {
                if (t < nowMin) continue;
                if (taken.some(([a, b]) => t < b && t + duration > a)) continue;
                slots.push(fmt(t));
            }
        }
        return { service: service.item_name, price_ghs: Number(service.item_price), duration_minutes: duration, date, free_times: slots };
    },

    async book_appointment(ctx, { service_item_id, start, customer_name, notes }) {
        const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(String(start).trim());
        if (!m) return { error: 'start must be YYYY-MM-DD HH:MM.' };
        const free = await handlers.list_available_slots(ctx, { service_item_id, date: m[1] });
        if (free.error) return free;
        if (!free.free_times.includes(m[2])) return { error: `${m[2]} is not free on ${m[1]}.`, free_times: free.free_times };
        const startsAt = `${m[1]}T${m[2]}:00.000Z`;
        const { data: booking, error } = await supabase.from('bookings').insert({
            business_name: ctx.business.name,
            business_id: ctx.business.id ? String(ctx.business.id) : null,
            customer_phone: ctx.customerPhone,
            customer_name: customer_name || null,
            service_item_id: String(service_item_id),
            service_name: free.service,
            starts_at: startsAt,
            duration_minutes: free.duration_minutes,
            notes: notes || null,
        }).select().single();
        if (error) return { error: 'Could not save the booking: ' + error.message };
        ctx.after.push(async () => {
            if (ctx.business.owner_phone) {
                await alertOwner(ctx.business, `📅 New booking: ${free.service} for ${customer_name || localPhone(ctx.customerPhone)} on ${m[1]} at ${m[2]}.` + (notes ? `\n📝 ${notes}` : '') + '\n\nTo write to this customer, swipe on this message and reply.',
                    { name: 'owner_new_booking', params: [ctx.business.name, free.service, customer_name || localPhone(ctx.customerPhone), `${m[1]} at ${m[2]}`] },
                    { customer_phone: ctx.customerPhone, kind: 'booking' });
            }
        });
        return { booked: true, booking_ref: shortId(booking.id), service: free.service, date: m[1], time: m[2], price_ghs: free.price_ghs };
    },

    async handoff_to_human(ctx, { kind, summary }) {
        const conv = ctx.conversation || await getConversation(ctx.business.name, ctx.customerPhone);
        await setStatus(conv, 'human', summary);
        await supabase.from('support_tickets').insert({
            business_name: ctx.business.name,
            business_id: ctx.business.id ? String(ctx.business.id) : null,
            customer_phone: ctx.customerPhone,
            kind,
            summary,
            status: 'open',
        });
        ctx.after.push(async () => {
            if (ctx.business.owner_phone) {
                await alertOwner(ctx.business,
                    `🙋 ${kind === 'complaint' ? 'Complaint' : 'A customer needs you'} (${localPhone(ctx.customerPhone)}): ${summary}\n\nThe bot has paused this chat. *Swipe on this message to reply*, and your answer goes to this customer.`,
                    { name: 'owner_customer_waiting', params: [ctx.business.name, localPhone(ctx.customerPhone), summary] },
                    { customer_phone: ctx.customerPhone });
            }
        });
        return { handed_off: true, tell_customer: 'The owner has been alerted and will reply here shortly.' };
    },

    async switch_business(ctx) {
        ctx.switchBusiness = true;
        return { ok: true };
    },
};

async function runTool(ctx, name, input) {
    const fn = handlers[name];
    if (!fn) return { error: 'Unknown tool ' + name };
    try {
        return await fn(ctx, input || {});
    } catch (e) {
        console.error('[agent] tool ' + name + ' failed:', e.message);
        return { error: 'The tool failed: ' + e.message };
    }
}

module.exports = { CUSTOMER_TOOLS, runTool, handlers, loadCatalogue, describeItem, searchItems, isBusinessOpen, openingHoursText, money, shortId, localPhone };
