// Industry templates. An industry is configuration only: the words the assistant
// uses, what the catalogue is called, which modules a new shop starts with, and
// a few rules that only some kinds of business need.
const INDUSTRIES = {
    restaurant: {
        label: 'restaurant / chop bar',
        catalogue: 'menu',
        itemWord: 'dish',
        defaultModules: { sales: true, support: true },
        guidance: [
            'Help customers choose food and drinks, suggest popular pairings (e.g. a drink with a main), and take the order.',
            'Ask about pepper level or extras only when it matters for the dish.',
            'Never claim a dish is safe for an allergy. Say you will pass the allergy on to the kitchen, add it as a note, and suggest they confirm with the shop.',
        ],
        preparingText: 'is now being prepared! 👨‍🍳',
    },
    grocery: {
        label: 'grocery and provisions shop',
        catalogue: 'product list',
        itemWord: 'product',
        defaultModules: { sales: true, support: true },
        guidance: [
            'Customers often send a whole list at once. Add every item you can match and say clearly which ones you could not find.',
            'Mention the size or pack (e.g. 1L, 5kg) when you confirm an item.',
        ],
        preparingText: 'is being packed! 🛍️',
    },
    pharmacy: {
        label: 'pharmacy',
        catalogue: 'product list',
        itemWord: 'product',
        defaultModules: { sales: true, support: true, bookings: false },
        guidance: [
            'You help customers buy over-the-counter products and answer questions about stock, prices, hours and delivery.',
            'You are not a pharmacist or doctor. Do not diagnose, recommend doses beyond what is printed on the pack, or say a medicine is safe with another medicine, in pregnancy, or for a child. For any of those, offer to connect them to the pharmacist (handoff_to_human).',
            'Items marked "prescription required" can only be sold after the pharmacist checks a prescription. Ask the customer to send a clear photo of it; the order is placed with a note and the pharmacist confirms before it is released.',
            'If someone describes an emergency (chest pain, difficulty breathing, heavy bleeding, poisoning, unconsciousness), tell them to go to the nearest hospital or call 112 immediately, and hand off to a human.',
        ],
        preparingText: 'is being packed by the pharmacist! 💊',
    },
    boutique: {
        label: 'fashion boutique',
        catalogue: 'collection',
        itemWord: 'item',
        defaultModules: { sales: true, support: true, bookings: true },
        guidance: [
            'Help customers find clothes, shoes and accessories. Ask for size and colour when the item has options, and put the choice in the order note.',
            'Be warm and stylish but honest: never invent colours, sizes or materials that are not in the catalogue.',
            'Some boutiques offer fittings or tailoring appointments (services in the catalogue). Use the booking tools for those.',
        ],
        preparingText: 'is being packed! 🛍️',
    },
    salon: {
        label: 'salon / barbershop',
        catalogue: 'service list',
        itemWord: 'service',
        defaultModules: { sales: false, support: true, bookings: true },
        guidance: [
            'Most customers want to book an appointment. Use list_available_slots, then book_appointment once they pick a time.',
        ],
        preparingText: 'is being prepared! ✂️',
    },
    other: {
        label: 'business',
        catalogue: 'catalogue',
        itemWord: 'item',
        defaultModules: { sales: true, support: true },
        guidance: [],
        preparingText: 'is being prepared!',
    },
};

function industryFor(name) {
    return INDUSTRIES[name] || INDUSTRIES.other;
}

module.exports = { INDUSTRIES, industryFor };
