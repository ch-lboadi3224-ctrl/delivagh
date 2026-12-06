/**
 * Media
 *
 * Turns voice notes and photos into text the bot can understand:
 * voice notes are transcribed (services/stt.js: Groq Whisper, GhanaNLP for Twi), photos of shopping lists are read (Gemini).
 */

const { transcribe } = require('./stt');

const GRAPH = 'https://graph.facebook.com/v19.0';

async function downloadMedia(mediaId) {
    // Media sent to a shop's own number is read with that shop's key.
    const headers = { Authorization: `Bearer ${require('./whatsappSend').currentSender().token}` };
    const meta = await fetch(`${GRAPH}/${mediaId}`, { headers, signal: AbortSignal.timeout(15000) });
    if (!meta.ok) throw new Error(`media lookup failed: ${meta.status}`);
    const { url, mime_type: mimeType } = await meta.json();
    if (!url) throw new Error('media lookup returned no url');

    const file = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
    if (!file.ok) throw new Error(`media download failed: ${file.status}`);
    return {
        data: Buffer.from(await file.arrayBuffer()),
        mimeType: mimeType || file.headers.get('content-type') || 'application/octet-stream'
    };
}

/**
 * Voice note → text, with the providers in STT_PROVIDERS (services/stt.js).
 * Returns '' if nothing was understood.
 */
async function transcribeVoiceNote(mediaId) {
    const audio = await downloadMedia(mediaId);
    return transcribe(audio);
}

const LIST_PROMPT = 'This photo was sent to a shop on WhatsApp. If it shows a shopping or order list ' +
    '(handwritten or printed), reply with just the items, one per line, with quantities as written. ' +
    'If it is not a shopping or order list, reply exactly: NOT_A_LIST';

/**
 * Photo → shopping list text, or null if the photo is not a list.
 */
async function readShoppingListPhoto(mediaId) {
    const { data, mimeType } = await downloadMedia(mediaId);
    const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GOOGLE_AI_KEY}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{
                    role: 'user',
                    parts: [
                        { inline_data: { mime_type: mimeType, data: data.toString('base64') } },
                        { text: LIST_PROMPT }
                    ]
                }],
                generationConfig: { maxOutputTokens: 600, temperature: 0 }
            }),
            signal: AbortSignal.timeout(30000)
        }
    );
    const j = await r.json();
    if (!r.ok) throw new Error(`photo reading failed: ${r.status} ${JSON.stringify(j).slice(0, 120)}`);
    const text = String(j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '').trim();
    if (!text || /NOT_A_LIST/.test(text)) return null;
    return text.slice(0, 800);
}

module.exports = { transcribeVoiceNote, readShoppingListPhoto };
