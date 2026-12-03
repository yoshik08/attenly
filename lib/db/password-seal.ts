import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'crypto';
import { configuredSessionKey, unsealSession } from '../erp/client';

/**
 * ERP passwords are encrypted on this server before they are written to MongoDB, and
 * only this server can decrypt them, to sign into the ERP for a sync.
 *
 *   AES-256-GCM, a fresh 12-byte IV per seal, the University ID as associated data (a
 *   sealed password only opens for the account it was sealed for), and a key of its own:
 *   HKDF-SHA256 of SESSION_SECRET, so it is never the key the captcha and session tokens use.
 *
 * Stored as "p1." + base64url(iv | tag | ciphertext) in the account's `creds` field.
 * `creds` written by the Oct 2026 build (sealSession({ pw })) still open, and are resealed
 * this way on the next write.
 *
 * Both deployments share SESSION_SECRET. Changing it makes every saved password
 * unreadable: each account then asks for its password once (needsPassword), it never
 * fails silently.
 */
const PREFIX = 'p1.';
const INFO = 'attenly erp password v1';

let cached: { secret: string; key: Buffer } | null = null;

function passwordKey(): Buffer | null {
  const raw = configuredSessionKey();
  if (!raw) return null;
  const secret = process.env.SESSION_SECRET ?? '';
  if (cached?.secret === secret) return cached.key;
  const key = Buffer.from(hkdfSync('sha256', raw, Buffer.alloc(0), INFO, 32));
  cached = { secret, key };
  return key;
}

/**
 * True when passwords can be sealed with a key that survives restarts. Without
 * SESSION_SECRET (a local dev server) a seal would not outlive the process, so the
 * password is kept as typed instead of locking the account out on the next restart.
 */
export function canSealPasswords(): boolean {
  try {
    return passwordKey() !== null;
  } catch {
    return false;
  }
}

/** Encrypts an ERP password for one account. Throws when no key is configured. */
export function sealPassword(universityId: string, password: string): string {
  const key = passwordKey();
  if (!key) throw new Error('SESSION_SECRET is not set: ERP passwords can’t be encrypted.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(universityId, 'utf8'));
  const ct = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64url');
}

/** Decrypts a sealed password for this account, or null when it can't be opened here. */
export function openPassword(universityId: string, sealed: string): string | null {
  if (typeof sealed !== 'string' || !sealed) return null;
  if (!sealed.startsWith(PREFIX)) {
    // The Oct 2026 build's seal: the session key, no account binding.
    const legacy = unsealSession<{ pw?: unknown }>(sealed);
    return typeof legacy?.pw === 'string' && legacy.pw ? legacy.pw : null;
  }
  try {
    const key = passwordKey();
    if (!key) return null;
    const buf = Buffer.from(sealed.slice(PREFIX.length), 'base64url');
    if (buf.length < 12 + 16 + 1) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
    decipher.setAAD(Buffer.from(universityId, 'utf8'));
    decipher.setAuthTag(buf.subarray(12, 28));
    const pw = Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
    return pw || null;
  } catch {
    return null;
  }
}

/** True for a value written by sealPassword (not the legacy seal, not plain text). */
export function isCurrentSeal(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

/**
 * A short, public fingerprint of the password key (an HMAC, not the key), so /api/health
 * on both deployments can be compared: they must match or the background sync can't open
 * passwords saved on the other one. Null when no key is configured.
 */
export function passwordKeyFingerprint(): string | null {
  try {
    const key = passwordKey();
    return key ? createHmac('sha256', key).update('attenly key fingerprint').digest('hex').slice(0, 10) : null;
  } catch {
    return null;
  }
}
