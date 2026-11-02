/**
 * New getBotReply function - Phase Engine Wrapper
 * 
 * This replaces the old getBotReply function with a simple wrapper
 * that calls the new phase-based conversation engine.
 */

const { processConversation } = require('../services/conversationEngine');

async function getBotReply(rawIncomingMsg, fromNumber, metadata = {}) {
    try {
        console.log('[getBotReply] Processing message from', fromNumber);
        const reply = await processConversation(fromNumber, rawIncomingMsg, metadata);
        console.log('[getBotReply] Reply generated, length:', reply ? reply.length : 0);
        return reply;
    } catch (error) {
        console.error('[getBotReply] Error:', error.message, error.stack);
        return 'Sorry, something went wrong. Please try again.';
    }
}

module.exports = { getBotReply };
