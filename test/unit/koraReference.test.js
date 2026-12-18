// Kora references and the order id the webhook reads back out of them (utils/koraReference.js).
const { test } = require('node:test');
const assert = require('node:assert');
const { orderIdFromReference, koraReference } = require('../../utils/koraReference');

const ID = '6c429e57-26b0-45b0-8638-ed5cb41a3989';

test('webhook finds the order for MoMo, link, retry and no-split references', () => {
    for (const ref of [
        'DELIVAGH-' + ID,
        'DELIVAGH-LINK-' + ID, // was read as "LINK-<id>", so paid links never marked the order paid
        'DELIVAGH-' + ID + '-Rmjb2k1x0',
        'DELIVAGH-LINK-' + ID + '-Rmjb2k1x0-NS',
        ('DELIVAGH-' + ID).toUpperCase(),
    ]) assert.equal(orderIdFromReference(ref), ID, ref);
    assert.equal(orderIdFromReference(''), '');
});

test('first attempt keeps the plain reference, a retry gets a new one', () => {
    assert.equal(koraReference('DELIVAGH-', ID, false), 'DELIVAGH-' + ID);
    const retry = koraReference('DELIVAGH-LINK-', ID, true);
    assert.match(retry, new RegExp('^DELIVAGH-LINK-' + ID + '-R[0-9a-z]+$'));
    assert.equal(orderIdFromReference(retry), ID);
});
