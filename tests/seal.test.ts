/** ERP passwords are encrypted before they go to the database: AES-256-GCM, bound to the account. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const KEY = 'd'.repeat(64);

test('without SESSION_SECRET nothing is sealed (a dev server keeps the password readable)', async () => {
  delete process.env.SESSION_SECRET;
  const seal = await import('../lib/db/password-seal');
  assert.equal(seal.canSealPasswords(), false);
  assert.throws(() => seal.sealPassword('9900000001', 'pw'));
  assert.equal(seal.passwordKeyFingerprint(), null);
});

test('a sealed password opens for its own account only, and never shows the plain text', async () => {
  process.env.SESSION_SECRET = KEY;
  const seal = await import('../lib/db/password-seal');
  assert.equal(seal.canSealPasswords(), true);
  const a = seal.sealPassword('9900000001', 'kl-test-pass');
  const b = seal.sealPassword('9900000001', 'kl-test-pass');
  assert.match(a, /^p1\.[A-Za-z0-9_-]+$/);
  assert.notEqual(a, b, 'a fresh IV every time');
  assert.ok(!a.includes('kl-test-pass'));
  assert.ok(!Buffer.from(a.slice(3), 'base64url').toString('latin1').includes('kl-test-pass'));
  assert.equal(seal.isCurrentSeal(a), true);
  assert.equal(seal.isCurrentSeal('kl-test-pass'), false);
  assert.equal(seal.openPassword('9900000001', a), 'kl-test-pass');
  assert.equal(seal.openPassword('9900000002', a), null, 'bound to the University ID');
  assert.equal(seal.openPassword('9900000001', 'p1.' + 'A'.repeat(40)), null);
  const tampered = a.slice(0, -2) + (a.endsWith('A') ? 'BB' : 'AA');
  assert.equal(seal.openPassword('9900000001', tampered), null, 'tampering is caught');
  assert.equal(seal.openPassword('9900000001', ''), null);
  assert.equal(seal.sealPassword('x', 'pässwörd ✓').length > 0, true);
  assert.equal(seal.openPassword('x', seal.sealPassword('x', 'pässwörd ✓')), 'pässwörd ✓');
});

test('the Oct 2026 seal still opens; another key opens nothing', async () => {
  process.env.SESSION_SECRET = KEY;
  const seal = await import('../lib/db/password-seal');
  const erp = await import('../lib/erp/client');
  const legacy = erp.sealSession({ pw: 'old-pass' });
  assert.equal(seal.openPassword('9900000001', legacy), 'old-pass');
  assert.equal(seal.isCurrentSeal(legacy), false);

  const mine = seal.sealPassword('9900000001', 'kl-test-pass');
  const print = seal.passwordKeyFingerprint();
  assert.match(print ?? '', /^[0-9a-f]{10}$/);
  process.env.SESSION_SECRET = 'e'.repeat(64);
  assert.notEqual(seal.passwordKeyFingerprint(), print, 'the fingerprint follows the key');
  assert.equal(seal.openPassword('9900000001', mine), null);
  assert.equal(seal.openPassword('9900000001', legacy), null);
  process.env.SESSION_SECRET = KEY;
  assert.equal(seal.passwordKeyFingerprint(), print, 'and is stable for one key');
  assert.equal(seal.openPassword('9900000001', mine), 'kl-test-pass');
});
