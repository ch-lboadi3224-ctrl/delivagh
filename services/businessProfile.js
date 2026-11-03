/**
 * Business Profile
 *
 * The bot serves different kinds of shops. The admin dashboard's "Bot Type"
 * (businesses.bot_type) picks a profile: the words the bot uses and a few
 * steps that only some shops need.
 */

const supabase = require('./supabase');

const PROFILES = {
    food: {
        type: 'food',
        catalogTitle: 'Menu',
        menuIntro: "Browse our items below and select what you'd like to order!",
        notePrompt: 'What would you like us to know? (e.g. no pepper, extra groundnuts, less spice)',
        preparingText: 'is now being prepared! 👨‍🍳 Sit tight, it will be ready soon.',
        deliveredText: 'has been delivered! 🎉 Enjoy your meal.',
        askSubstitution: false,
        aiDescription: 'a food business (restaurant, chop bar, fast food or bakery)',
        example: '2 jollof rice',
    },
    grocery: {
        type: 'grocery',
        catalogTitle: 'Products',
        menuIntro: 'Pick what you need below, or just type your list (e.g. *2 milk, 1 bread*).',
        notePrompt: 'Any notes for this item? (e.g. preferred brand, ripe or unripe)',
        preparingText: 'is being packed! 🛍️ We will let you know when it is ready.',
        deliveredText: 'has been delivered! 🎉 Thanks for shopping with us.',
        askSubstitution: true,
        aiDescription: 'a grocery and provisions shop (packaged food, drinks, fresh produce, toiletries and household items)',
        example: '2 milk, 1 bread',
    },
    retail: {
        type: 'retail',
        catalogTitle: 'Products',
        menuIntro: 'Browse our products below, or just type what you need.',
        notePrompt: 'Any notes for this item? (e.g. size, colour)',
        preparingText: 'is being packed! 🛍️ We will let you know when it is ready.',
        deliveredText: 'has been delivered! 🎉 Thanks for shopping with us.',
        askSubstitution: false,
        aiDescription: 'a shop selling products (not food)',
        example: '1 black t-shirt',
    },
};

// Dashboard bot_type values → profile
const TYPE_TO_PROFILE = {
    food: 'food',
    food_fast: 'food',
    chop_bar: 'food',
    bakery: 'food',
    grocery: 'grocery',
    retail: 'retail',
};

function profileForType(botType) {
    return PROFILES[TYPE_TO_PROFILE[botType] || 'food'];
}

const CACHE_MS = 60 * 1000;
const cache = new Map();

async function getProfile(businessName) {
    const hit = cache.get(businessName);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.profile;

    let botType = null;
    const { data: byName } = await supabase
        .from('businesses')
        .select('bot_type')
        .eq('name', businessName)
        .maybeSingle();
    botType = byName?.bot_type || null;
    if (!byName) {
        const { data: byBizName } = await supabase
            .from('businesses')
            .select('bot_type')
            .eq('business_name', businessName)
            .maybeSingle();
        botType = byBizName?.bot_type || null;
    }

    const profile = profileForType(botType);
    cache.set(businessName, { profile, at: Date.now() });
    return profile;
}

module.exports = { getProfile, profileForType, PROFILES };
