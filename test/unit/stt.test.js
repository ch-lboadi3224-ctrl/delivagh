// Speech-to-text provider chain (services/stt.js). fetch is faked.
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const { transcribe } = require('../../services/stt');

const realFetch = globalThis.fetch;
const env = { ...process.env };
afterEach(() => { globalThis.fetch = realFetch; process.env = { ...env }; });
const audio = { data: Buffer.from('ogg'), mimeType: 'audio/ogg' };
const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

test('groq is the default provider', async () => {
    Object.assign(process.env, { GROQ_API_KEY: 'g' }); delete process.env.STT_PROVIDERS;
    globalThis.fetch = async url => { assert.match(String(url), /groq/); return reply(200, { text: ' two jollof ' }); };
    assert.equal(await transcribe(audio), 'two jollof');
});

test('GhanaNLP is used when Whisper hears nothing, and is skipped when not configured', async () => {
    Object.assign(process.env, { GROQ_API_KEY: 'g', STT_PROVIDERS: 'groq,ghananlp' });
    delete process.env.GHANANLP_API_KEY;
    globalThis.fetch = async () => reply(200, { text: '' });
    assert.equal(await transcribe(audio), '', 'GhanaNLP not configured: nothing heard');

    Object.assign(process.env, { GHANANLP_API_KEY: 'k', GHANANLP_ASR_URL: 'https://asr.example.test/transcribe' });
    const calls = [];
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), headers: init.headers });
        return /groq/.test(String(url)) ? reply(200, { text: '' }) : reply(200, '"Me pɛ jollof"');
    };
    assert.equal(await transcribe(audio), 'Me pɛ jollof');
    assert.match(calls[1].url, /language=tw/);
    assert.equal(calls[1].headers['Ocp-Apim-Subscription-Key'], 'k');
});

test('with no provider configured it fails, so the customer is asked to type', async () => {
    delete process.env.GROQ_API_KEY; delete process.env.GROQ_API_KEY_2; process.env.STT_PROVIDERS = 'groq';
    await assert.rejects(transcribe(audio), /no speech-to-text provider/);
});
