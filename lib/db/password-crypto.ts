import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Encryption at rest for saved ERP passwords (AES-256-GCM).
 *
 * The key is ERP_PASSWORD_KEY, kept apart from SESSION_SECRET on purpose: the
 * Oct 2026 build sealed passwords with SESSION_SECRET, and rotating that secret
 * locked everyone out of their sync. This key protects passwords only and is not
 * meant to be rotated. If it ever must be, put the old key in
 * ERP_PASSWORD_KEY_PREVIOUS (comma-separated for several) so passwords saved
 * under it still open; each one is re-encrypted under the new key on its next
 * successful sync.
 *
 * Stored form: `v1.<keyId>.<iv>.<tag>.<ciphertext>`, base64url parts. keyId is
 * the first 8 hex chars of SHA-256(key), so the right key is picked without
 * trial decryption and a wrong key is reported as such.
 */

const PREFIX = 'v1';
const DEV_KEY = createHash('sha256').update('attenly-dev-erp-password-key').digest();
let warned = false;

function parseKey(raw: string, name: string): Buffer {
  const s = raw.trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  if (buf.length !== 32) throw new Error(`${name} must decode to 32 bytes (64 hex chars or base64)`);
  return buf;
}

const keyId = (key: Buffer) => createHash('sha256').update(key).digest('hex').slice(0, 8);

/** The key new passwords are encrypted with. Throws in production when it is not set. */
function currentKey(): Buffer {
  const raw = process.env.ERP_PASSWORD_KEY;
  if (raw) return parseKey(raw, 'ERP_PASSWORD_KEY');
  if (process.env.NODE_ENV === 'production') {
    throw new Error('ERP_PASSWORD_KEY is not set. Set it (openssl rand -hex 32) before saving ERP passwords.');
  }
  if (!warned) {
    warned = true;
    console.warn('[erp-password] ERP_PASSWORD_KEY not set — using a fixed development key. Set it in production.');
  }
  return DEV_KEY;
}

/** Every key a stored password may have been encrypted with, by key id. */
function knownKeys(): Map<string, Buffer> {
  const keys = new Map<string, Buffer>();
  try {
    const k = currentKey();
    keys.set(keyId(k), k);
  } catch {
    // No current key in production: only previous keys (if any) can open anything.
  }
  for (const raw of (process.env.ERP_PASSWORD_KEY_PREVIOUS ?? '').split(',')) {
    if (!raw.trim()) continue;
    const k = parseKey(raw, 'ERP_PASSWORD_KEY_PREVIOUS');
    keys.set(keyId(k), k);
  }
  return keys;
}

export function encryptPassword(password: string): string {
  const key = currentKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, keyId(key), iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.');
}

/**
 * Open a stored password. `stale` means it was encrypted under a previous key
 * and should be re-encrypted. Null when no known key opens it or it was tampered with.
 */
export function decryptPassword(stored: string): { password: string; stale: boolean } | null {
  const parts = stored.split('.');
  if (parts.length !== 5 || parts[0] !== PREFIX) return null;
  const [, id, iv, tag, ct] = parts;
  try {
    const keys = knownKeys();
    const key = keys.get(id);
    if (!key) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const password = Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
    let stale = false;
    try {
      stale = keyId(currentKey()) !== id;
    } catch {
      stale = false; // nothing to re-encrypt with
    }
    return { password, stale };
  } catch {
    return null;
  }
}
