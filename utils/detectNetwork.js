/**
 * Detect mobile network from Ghana phone number
 * @param {string} phone - Phone number in any format
 * @returns {string} - Network name: MTN, AIRTELTIGO, TELECEL, or UNKNOWN
 */
function detectNetwork(phone) {
    if (!phone) return 'UNKNOWN';
    
    // Normalize phone number - remove all non-digits
    const num = phone.replace(/\D/g, '');
    
    // Handle both local (0XX) and international (+233XX) formats
    const local = num.startsWith('233') ? '0' + num.slice(3) : num;
    
    // MTN Ghana prefixes
    const MTN = ['024', '054', '055', '059', '025', '053'];
    
    // AirtelTigo Ghana prefixes
    const AIRTELTIGO = ['027', '057', '026', '056'];
    
    // Telecel (Vodafone) Ghana prefixes
    const TELECEL = ['020', '050'];
    
    // Check network by prefix
    if (MTN.some(p => local.startsWith(p))) return 'MTN';
    if (AIRTELTIGO.some(p => local.startsWith(p))) return 'AIRTELTIGO';
    if (TELECEL.some(p => local.startsWith(p))) return 'TELECEL';
    
    return 'UNKNOWN';
}

module.exports = { detectNetwork };
