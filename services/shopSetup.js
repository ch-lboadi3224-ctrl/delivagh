// What every newly approved shop needs before customers can use it: the smart
// assistant, a WhatsApp number for the owner's alerts, and opening hours.
const supabase = require('./supabase');

const DEFAULT_SETTINGS = {
    is_open: true, open_time: '08:00', close_time: '22:00', auto_accept: false,
    delivery_enabled: true, pickup_enabled: true, delivery_fee: 0,
};

/** 0241234567 / +233 24 123 4567 -> 233241234567, the form WhatsApp sends to. Null when there is no number. */
function alertPhone(phone) {
    const d = String(phone || '').replace(/\D/g, '');
    if (!d) return null;
    return d.length === 10 && d.startsWith('0') ? '233' + d.slice(1) : d;
}

/**
 * Fields to save on a shop when it is approved. A shop waiting for approval
 * starts on the smart assistant; one that was live before keeps its own choice.
 * An alert number the owner already set is kept.
 */
function newShopFields({ status = 'pending', phone, owner_phone } = {}) {
    const fields = {};
    if (!status || status === 'pending') fields.ai_engine = 'agent';
    if (!owner_phone && alertPhone(phone)) fields.owner_phone = alertPhone(phone);
    return fields;
}

/** Give the shop opening hours if it has none. Never changes hours already saved. */
async function ensureSettings(businessName) {
    const { error } = await supabase.from('business_settings')
        .upsert([{ business_name: businessName, ...DEFAULT_SETTINGS }], { onConflict: 'business_name', ignoreDuplicates: true });
    if (error) throw new Error('Could not save opening hours: ' + error.message);
}

module.exports = { newShopFields, ensureSettings, alertPhone, DEFAULT_SETTINGS };
