/**
 * Extract quantity from natural language messages
 * Handles patterns like "just 1", "one", "2 please", "x2", etc.
 * Also handles Pidgin English like "make e be 2", "abeg 1"
 * 
 * @param {string} msg - The customer's message
 * @returns {number|null} - The extracted quantity (1-99) or null if not found
 */
function extractQuantity(msg) {
    if (!msg || typeof msg !== 'string') return null;
    
    const trimmed = msg.trim().toLowerCase();
    
    // Return null for non-quantity messages
    const nonQuantityPatterns = [
        /^(yes|yeah|yep|yup|no|nope|hi|hello|hey|menu|checkout|back|done|thanks|thank you|ok|okay)$/i,
        /^(same|different|pickup|delivery|cash|momo)$/i
    ];
    
    if (nonQuantityPatterns.some(pattern => pattern.test(trimmed))) {
        return null;
    }
    
    // Word numbers mapping
    const wordNumbers = {
        'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5,
        'six': 6, 'seven': 7, 'eight': 8, 'nine': 9, 'ten': 10
    };
    
    // Check for word numbers with optional prefix/suffix
    // "just one", "one please", "only two", etc.
    for (const [word, num] of Object.entries(wordNumbers)) {
        const wordPattern = new RegExp(`^(just\\s+|only\\s+|x\\s*|abeg\\s+|make\\s+e\\s+be\\s+)?${word}(\\s+please|\\s+ok|\\s+thanks|\\s+of\\s+those)?$`, 'i');
        if (wordPattern.test(trimmed)) {
            return num;
        }
    }
    
    // Extract digits from the message
    const digitMatch = trimmed.match(/\d+/);
    if (!digitMatch) return null;
    
    const num = parseInt(digitMatch[0], 10);
    
    // Validate range (1-99)
    if (num < 1 || num > 99 || !Number.isFinite(num)) {
        return null;
    }
    
    // Check if it's in a valid quantity context
    // Patterns: "1", "just 1", "only 2", "x2", "x 2", "1 please", "2 ok", "3 thanks"
    // Also Pidgin: "make e be 2", "abeg 1", "2 of those"
    const quantityPatterns = [
        /^\d+$/,                                    // Plain digit: "1", "2"
        /^(just|only|x|abeg)\s*\d+$/,              // Prefix: "just 1", "only 2", "x2", "abeg 1"
        /^\d+\s*(please|ok|okay|thanks|thank you|of those)$/,  // Suffix: "1 please", "2 ok", "2 of those"
        /^make\s+e\s+be\s+\d+$/,                   // Pidgin: "make e be 2"
        /^(just|only)\s+\d+\s+(please|ok|thanks)$/ // Combined: "just 1 please"
    ];
    
    const isQuantityContext = quantityPatterns.some(pattern => pattern.test(trimmed));
    
    if (isQuantityContext) {
        return num;
    }
    
    return null;
}

module.exports = { extractQuantity };
