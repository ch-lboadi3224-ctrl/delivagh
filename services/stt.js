// Speech-to-text providers for voice notes. Pick them in order with STT_PROVIDERS
// (comma separated, default "groq"); the first one that hears something wins.
//
//   groq      Whisper on Groq (GROQ_API_KEY, GROQ_API_KEY_2). Good for English and
//             Ghanaian English; it does not understand Twi.
//   ghananlp  GhanaNLP Khaya ASR for Twi and other Ghanaian languages. Needs
//             GHANANLP_API_KEY and GHANANLP_ASR_URL (the transcribe URL from your
//             GhanaNLP developer portal); GHANANLP_LANGUAGE defaults to "tw".
//             Not tested against the live service yet.
//
// Each provider: async ({ data, mimeType }) -> { text, language? } or throws.
// A provider that is not configured is skipped.

async function groq({ data, mimeType }) {
    const keys = [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_2].filter(Boolean);
    if (!keys.length) return null;
    let lastError = null;
    for (const key of keys) {
        try {
            const form = new FormData();
            form.append('file', new Blob([data], { type: mimeType }), 'voice-note.ogg');
            form.append('model', process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo');
            form.append('response_format', 'json');
            const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
                method: 'POST',
                headers: { Authorization: `Bearer ${key}` },
                body: form,
                signal: AbortSignal.timeout(30000),
            });
            const j = await r.json();
            if (!r.ok) throw new Error(`transcription failed: ${r.status} ${JSON.stringify(j).slice(0, 120)}`);
            return { text: String(j.text || '').trim() };
        } catch (e) {
            lastError = e;
        }
    }
    throw lastError;
}

async function ghananlp({ data, mimeType }) {
    const key = process.env.GHANANLP_API_KEY;
    const base = process.env.GHANANLP_ASR_URL;
    if (!key || !base) return null;
    const language = process.env.GHANANLP_LANGUAGE || 'tw';
    const url = new URL(base);
    if (!url.searchParams.has('language')) url.searchParams.set('language', language);
    const r = await fetch(url, {
        method: 'POST',
        headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': mimeType || 'audio/ogg' },
        body: data,
        signal: AbortSignal.timeout(30000),
    });
    const raw = await r.text();
    if (!r.ok) throw new Error(`GhanaNLP ASR failed: ${r.status} ${raw.slice(0, 120)}`);
    let text = raw;
    try { const j = JSON.parse(raw); text = typeof j === 'string' ? j : (j.text || j.transcription || j.result || ''); } catch { /* plain text */ }
    return { text: String(text || '').trim(), language };
}

const PROVIDERS = { groq, ghananlp };

/** Audio -> text with the configured providers. '' when nobody heard anything. */
async function transcribe(audio) {
    const order = String(process.env.STT_PROVIDERS || 'groq').split(',').map(s => s.trim()).filter(Boolean);
    let lastError = null, tried = 0;
    for (const name of order) {
        const provider = PROVIDERS[name];
        if (!provider) { console.warn('[stt] unknown provider', name); continue; }
        try {
            const result = await provider(audio);
            if (result === null) continue; // not configured
            tried++;
            if (result.text) return result.text;
        } catch (e) {
            tried++;
            lastError = e;
            console.error(`[stt] ${name}:`, e.message);
        }
    }
    if (!tried) throw new Error('no speech-to-text provider configured');
    if (lastError && tried === 1) throw lastError;
    return '';
}

module.exports = { transcribe, PROVIDERS };
