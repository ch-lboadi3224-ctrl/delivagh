// Encrypts secrets we must keep in the database (a shop's WhatsApp access key),
// so a leaked table or backup is useless without WA_TOKEN_KEY.
// AES-256-GCM; the stored text is "v1.<iv>.<tag>.<data>" in base64url.
const crypto = require('crypto');

function key() {
    const raw = process.env.WA_TOKEN_KEY;
    if (!raw || raw.length < 32) throw new Error('WA_TOKEN_KEY is not set (needs at least 32 characters)');
    return crypto.createHash('sha256').update(raw).digest();
}

function isConfigured() {
    return !!(process.env.WA_TOKEN_KEY && process.env.WA_TOKEN_KEY.length >= 32);
}

function seal(plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
    return ['v1', iv, cipher.getAuthTag(), data].map(p => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

function open(sealed) {
    const [v, iv, tag, data] = String(sealed || '').split('.');
    if (v !== 'v1' || !iv || !tag || !data) throw new Error('Unreadable secret');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

module.exports = { seal, open, isConfigured };
