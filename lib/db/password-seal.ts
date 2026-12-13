import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'crypto';
import { configuredSessionKey, decodeSessionSecret } from '../erp/client';

/**
 * ERP passwords are encrypted on this server before they are written to MongoDB, and
 * only this server can decrypt them, to sign into the ERP for a sync.
 *
 *   AES-256-GCM, a fresh 12-byte IV per seal, the University ID as associated data (a
 *   sealed password only opens for the account it was sealed for), and a key of its own:
 *   HKDF-SHA256 of SESSION_SECRET, so it is never the key the captcha and session tokens use.
 *
 * Stored as "p2.<key fingerprint>." + base64url(iv | tag | ciphertext) in `creds`. The
 * fingerprint says which key sealed it, so a deployment configured with another key can
 * tell "not my key" (a setup problem: don't pause the account) from "unreadable".
 * "p1." seals (Nov 2026) and the Oct 2026 build's sealSession({ pw }) still open, and are
 * resealed as p2 on the next write.
 *
 * Every deployment must share SESSION_SECRET. To move to a new one without anyone
 * re-entering a password, put the old value in SESSION_SECRET_PREVIOUS (comma-separated
 * for several): seals made with it still open, and are resealed with the new key.
 */
const P1 = 'p1.';
const P2 = 'p2.';
const INFO = 'attenly erp password v1';

interface PasswordKey {
  /** The password key (HKDF of the session key). */
  key: Buffer;
  /** The session key it came from (the Oct 2026 seal used that one directly). */
  raw: Buffer;
  fp: string;
}

let cached: { env: string; keys: PasswordKey[] } | null = null;

function derive(raw: Buffer): PasswordKey {
  const key = Buffer.from(hkdfSync('sha256', raw, Buffer.alloc(0), INFO, 32));
  const fp = createHmac('sha256', key).update('attenly key fingerprint').digest('hex').slice(0, 10);
  return { key, raw, fp };
}

/** This server's password keys: the current one first, then any previous ones. Throws on a malformed secret. */
function passwordKeys(): PasswordKey[] {
  const env = `${process.env.SESSION_SECRET ?? ''}|${process.env.SESSION_SECRET_PREVIOUS ?? ''}`;
  if (cached?.env === env) return cached.keys;
  const keys: PasswordKey[] = [];
  const current = configuredSessionKey();
  if (current) {
    keys.push(derive(current));
    for (const s of (process.env.SESSION_SECRET_PREVIOUS ?? '').split(',')) {
      if (!s.trim()) continue;
      try {
        const k = derive(decodeSessionSecret(s));
        if (!keys.some((x) => x.fp === k.fp)) keys.push(k);
      } catch {
        console.error('[password-seal] a SESSION_SECRET_PREVIOUS value does not decode to 32 bytes; ignored.');
      }
    }
  }
  cached = { env, keys };
  return keys;
}

function currentKey(): PasswordKey | null {
  return passwordKeys()[0] ?? null;
}

/**
 * True when passwords can be sealed with a key that survives restarts. Without
 * SESSION_SECRET (a local dev server) a seal would not outlive the process, so the
 * password is kept as typed instead of locking the account out on the next restart.
 */
export function canSealPasswords(): boolean {
  try {
    return currentKey() !== null;
  } catch {
    return false;
  }
}

/** Encrypts an ERP password for one account. Throws when no key is configured. */
export function sealPassword(universityId: string, password: string): string {
  const k = currentKey();
  if (!k) throw new Error('SESSION_SECRET is not set: ERP passwords can’t be encrypted.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', k.key, iv);
  cipher.setAAD(Buffer.from(universityId, 'utf8'));
  const ct = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return `${P2}${k.fp}.${Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64url')}`;
}

function openGcm(key: Buffer, body: string, aad: string | null): Buffer | null {
  try {
    const buf = Buffer.from(body, 'base64url');
    if (buf.length < 12 + 16 + 1) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
    if (aad != null) decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]);
  } catch {
    return null;
  }
}

/** Decrypts a sealed password for this account with any of this server's keys, or null. */
export function openPassword(universityId: string, sealed: string): string | null {
  if (typeof sealed !== 'string' || !sealed) return null;
  let keys: PasswordKey[];
  try {
    keys = passwordKeys();
  } catch {
    return null;
  }
  if (sealed.startsWith(P2)) {
    const dot = sealed.indexOf('.', P2.length);
    if (dot < 0) return null;
    const fp = sealed.slice(P2.length, dot);
    const k = keys.find((x) => x.fp === fp);
    const pt = k ? openGcm(k.key, sealed.slice(dot + 1), universityId) : null;
    return pt?.toString('utf8') || null;
  }
  if (sealed.startsWith(P1)) {
    for (const k of keys) {
      const pt = openGcm(k.key, sealed.slice(P1.length), universityId);
      if (pt) return pt.toString('utf8') || null;
    }
    return null;
  }
  // The Oct 2026 build's seal: the session key itself, JSON { pw }, no account binding.
  for (const k of keys) {
    const pt = openGcm(k.raw, sealed, null);
    if (!pt) continue;
    try {
      const obj = JSON.parse(pt.toString('utf8')) as { pw?: unknown };
      return typeof obj.pw === 'string' && obj.pw ? obj.pw : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** True for a value sealed with this server's current key (anything else is resealed on the next write). */
export function isCurrentSeal(value: unknown): boolean {
  const k = typeof value === 'string' && value.startsWith(P2) ? currentKey() : null;
  return Boolean(k && (value as string).startsWith(`${P2}${k.fp}.`));
}

/**
 * Why a saved seal does not open here:
 *   'other_key' — it was sealed with a key this server doesn't have. The password is fine;
 *                 this deployment's SESSION_SECRET differs from the one that saved it.
 *   'unreadable' — anything else (a seal from before fingerprints, a damaged value).
 */
export function unreadableBecause(sealed: string): 'other_key' | 'unreadable' {
  if (typeof sealed === 'string' && sealed.startsWith(P2)) {
    const dot = sealed.indexOf('.', P2.length);
    const fp = dot > 0 ? sealed.slice(P2.length, dot) : '';
    try {
      if (fp && !passwordKeys().some((k) => k.fp === fp)) return 'other_key';
    } catch {
      return 'other_key';
    }
  }
  return 'unreadable';
}

/** The fingerprint a p2 seal names, or null. */
export function sealFingerprint(sealed: unknown): string | null {
  if (typeof sealed !== 'string' || !sealed.startsWith(P2)) return null;
  const dot = sealed.indexOf('.', P2.length);
  return dot > 0 ? sealed.slice(P2.length, dot) : null;
}

/**
 * A short, public fingerprint of the password key (an HMAC, not the key), so /api/health
 * on both deployments can be compared: they must match or the background sync can't open
 * passwords saved on the other one. Null when no key is configured.
 */
export function passwordKeyFingerprint(): string | null {
  try {
    return currentKey()?.fp ?? null;
  } catch {
    return null;
  }
}

/** Fingerprints of the previous keys this server still opens seals with. */
export function previousKeyFingerprints(): string[] {
  try {
    return passwordKeys().slice(1).map((k) => k.fp);
  } catch {
    return [];
  }
}
