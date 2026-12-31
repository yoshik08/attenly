import type { WithId } from 'mongodb';
import { getDb } from './mongo';
import { canSealPasswords, isCurrentSeal, openPassword, sealFingerprint, sealPassword } from './password-seal';
import { cleanHolidays, cleanRoomChanges, type Holiday, type RoomChange } from '../prefs';
import { cleanLabel } from '../label';
import { cleanTimings, type PeriodTime } from '../timings';

/**
 * Attenly user, keyed by Google account id.
 *
 * ERP passwords are encrypted before they reach the database (lib/db/password-seal.ts):
 * each account keeps its sealed password in `creds`, and only this server can open it.
 * The primary account is mirrored at the top level as erpUid / creds; every linked
 * account (primary included) lives in `accounts`.
 *
 * `erpPass` is the plain-text password earlier builds stored. It is only ever read to
 * seal it: every write of the accounts list replaces it with `creds`.
 */
export interface SyncErrorInfo {
  code: string;
  message: string;
  at: Date;
}

export interface ErpAccount {
  universityId: string;
  erpPass?: string;
  creds?: string;
  /**
   * The same password sealed by deployments configured with another key (p2 seals, one per
   * key, newest first). A deployment that can't open `creds` uses the one it can, so a
   * password entered on one site never stops another from syncing.
   */
  otherSeals?: string[];
  label?: string;
  addedAt: Date;
  /** The saved password is missing, unreadable or was rejected; syncing waits for it. */
  needsPassword?: boolean;
  lastError?: SyncErrorInfo | null;
  lastSyncAt?: Date | null;
  /** Year and semester (ERP ids) to sync; unset means the newest term with attendance. */
  term?: { academicyear: string; semesterid: string } | null;
  /** When the term was last picked or set back to automatic: a snapshot older than this shows the old choice. */
  termChangedAt?: Date;
  /** When each period starts and ends (Settings → Class timings); unset means the ERP's or the programme's. */
  timings?: PeriodTime[];
}

export interface UserDoc {
  googleId: string;
  email: string;
  name?: string;
  erpUid?: string;
  erpPass?: string;
  universityId?: string;
  creds?: string;
  accounts?: ErpAccount[];
  /** Last day attendance is taken, YYYY-MM-DD. Per user, shown on Forecast. */
  lastInstructionDay?: string | null;
  /** Days without classes (Holidays tab). Forecast, Up next, Plan the day and History skip them. */
  holidays?: Holiday[];
  /** Courses moved to another room for a while (Settings → Room changes). */
  roomChanges?: RoomChange[];
  /** When their newest Google sign-in ends; null once signed out (lib/db/sign-ins.ts). */
  signedInUntil?: Date | null;
  createdAt?: Date;
  updatedAt: Date;
}

const usersCol = async () => (await getDb()).collection<UserDoc>('users');

export async function getUser(googleId: string): Promise<WithId<UserDoc> | null> {
  return (await usersCol()).findOne({ googleId });
}

/** Linked accounts, primary first. A legacy single-account document reads as one account. */
export function accountsOf(user: UserDoc): ErpAccount[] {
  if (user.accounts && user.accounts.length > 0) return user.accounts;
  const universityId = user.erpUid ?? user.universityId;
  if (!universityId) return [];
  return [
    {
      universityId,
      ...(user.erpPass ? { erpPass: user.erpPass } : {}),
      ...(user.creds ? { creds: user.creds } : {}),
      addedAt: user.updatedAt,
    },
  ];
}

export function findAccount(user: UserDoc, universityId?: string | null): ErpAccount | null {
  const list = accountsOf(user);
  if (universityId) return list.find((a) => a.universityId === universityId) ?? null;
  return list[0] ?? null;
}

/**
 * The password to log in with: the sealed copy opened, or the plain text an earlier build
 * stored (`migrated`: the next write seals it). Null when neither is usable.
 */
export function resolvePassword(account: ErpAccount): { password: string; migrated: boolean } | null {
  for (const sealed of [account.creds, ...(account.otherSeals ?? [])]) {
    if (!sealed) continue;
    const opened = openPassword(account.universityId, sealed);
    if (opened) return { password: opened, migrated: !isCurrentSeal(sealed) };
  }
  if (account.erpPass) return { password: account.erpPass, migrated: true };
  return null;
}

/**
 * Whether `password` is still the one saved for the account. False once another was entered (or
 * the account was unlinked) after a sync or a read picked it up: the ERP refusing that older
 * password is then no reason to pause the account, whose new password hasn't been tried.
 */
export async function passwordStillSaved(googleId: string, universityId: string, password: string): Promise<boolean> {
  const user = await getUser(googleId);
  const account = user ? findAccount(user, universityId) : null;
  return Boolean(account && resolvePassword(account)?.password === password);
}

/**
 * True when a password is saved but none of its seals opens on this server: it was saved on a
 * deployment whose SESSION_SECRET differs. That is this server's problem, not the account's,
 * so it is never written to the database as a pause; the view and the sync work it out here.
 */
export function passwordUnreadableHere(account: ErpAccount): boolean {
  return !account.erpPass && Boolean(account.creds || account.otherSeals?.length) && canSealPasswords() && resolvePassword(account) === null;
}

/** What the account shows on a deployment that can't open its saved password. */
export const UNREADABLE_HERE =
  'This Attenly site can’t open the ERP password saved on your other Attenly site. Enter it once here; the other site keeps working.';

/** The account's password as it is written to the database: sealed whenever a key is configured. */
function storedPassword(universityId: string, password: string): Pick<ErpAccount, 'creds' | 'erpPass'> {
  if (canSealPasswords()) return { creds: sealPassword(universityId, password) };
  if (process.env.VERCEL || process.env.RENDER_EXTERNAL_URL) {
    // Never store a readable password on a real deployment because its secret went missing.
    throw new Error('SESSION_SECRET is not set on this deployment, so the ERP password can’t be saved safely.');
  }
  console.warn('[users] SESSION_SECRET is not set: keeping the ERP password unencrypted on this dev server.');
  return { erpPass: password };
}

/** Public view of an account; never includes a password. */
export interface AccountView {
  universityId: string;
  label: string | null;
  primary: boolean;
  needsPassword: boolean;
  lastError: { code: string; message: string; at: string } | null;
  lastSyncAt: string | null;
  term: { academicyear: string; semesterid: string } | null;
  /** The class timings saved for this account, or null when none are. */
  timings: PeriodTime[] | null;
}

export function viewAccounts(user: UserDoc): AccountView[] {
  return accountsOf(user).map((a, i) => {
    const paused = Boolean(a.needsPassword) && !pausedByUnreadableSeal(a);
    const unreadable = !paused && passwordUnreadableHere(a);
    const lastError = unreadable
      ? { code: 'needs_password', message: UNREADABLE_HERE, at: new Date().toISOString() }
      : a.lastError && !pausedByUnreadableSeal(a)
        ? { code: a.lastError.code, message: a.lastError.message, at: new Date(a.lastError.at).toISOString() }
        : null;
    return {
    universityId: a.universityId,
    label: a.label ?? null,
    primary: i === 0,
    needsPassword: paused || unreadable || (!a.erpPass && !a.creds && !a.otherSeals?.length),
    lastError,
    lastSyncAt: a.lastSyncAt ? new Date(a.lastSyncAt).toISOString() : null,
    term: a.term ? { academicyear: a.term.academicyear, semesterid: a.term.semesterid } : null,
    timings: a.timings?.length ? cleanTimings(a.timings) : null,
    };
  });
}

/**
 * An account as it is written: a plain-text password (an earlier build's) or a legacy
 * seal is replaced by a current seal, so no write ever leaves a readable password behind.
 */
function cleanAccount(a: ErpAccount): ErpAccount {
  const out: ErpAccount = { ...a };
  if (!canSealPasswords()) {
    if (out.erpPass) delete out.creds;
    return out;
  }
  const others = [...(out.otherSeals ?? [])];
  if (!(out.creds && isCurrentSeal(out.creds) && openPassword(out.universityId, out.creds))) {
    const opened = out.creds ? openPassword(out.universityId, out.creds) : null;
    const plain = opened ?? out.erpPass ?? null;
    if (plain) {
      // A seal this server can't open is another deployment's: it is kept, never overwritten.
      if (out.creds && !opened) others.unshift(out.creds);
      out.creds = sealPassword(out.universityId, plain);
    }
  }
  if (out.creds) delete out.erpPass;
  out.otherSeals = otherSealsFor(out.universityId, out.creds, others);
  if (out.otherSeals.length === 0) delete out.otherSeals;
  return out;
}

/**
 * The seals worth keeping next to `creds`: one per key, newest first, none with the key
 * `creds` was sealed with. One opened with an old key of this server's is resealed with
 * the current key.
 */
function otherSealsFor(universityId: string, creds: string | undefined, seals: string[]): string[] {
  const seen = new Set<string>();
  const mine = sealFingerprint(creds);
  if (mine) seen.add(mine);
  const out: string[] = [];
  for (const raw of seals) {
    let sealed = raw;
    if (typeof sealed !== 'string' || !sealed) continue;
    if (!isCurrentSeal(sealed)) {
      const plain = openPassword(universityId, sealed);
      if (plain) sealed = sealPassword(universityId, plain);
    }
    const fp = sealFingerprint(sealed);
    if (!fp || seen.has(fp)) continue; // only p2 seals say whose they are
    seen.add(fp);
    out.push(sealed);
  }
  return out.slice(0, 4);
}

/** Top-level mirror of the primary account, plus the fields that must go. */
function mirror(accounts: ErpAccount[]): { set: Partial<UserDoc>; unset: Record<string, ''> } {
  const p = accounts[0];
  if (!p) return { set: {}, unset: { erpUid: '', erpPass: '', universityId: '', creds: '' } };
  const set: Partial<UserDoc> = { erpUid: p.universityId, universityId: p.universityId };
  const unset: Record<string, ''> = {};
  if (p.creds) {
    set.creds = p.creds;
    unset.erpPass = '';
  } else if (p.erpPass) {
    set.erpPass = p.erpPass;
    unset.creds = '';
  } else {
    unset.erpPass = '';
    unset.creds = '';
  }
  return { set, unset };
}

/**
 * Read-modify-write of the accounts list with an optimistic check on
 * updatedAt, so a background sync and a link from the browser can't silently
 * overwrite each other. `change` returns the new list, or null for no change.
 */
async function mutateAccounts(
  googleId: string,
  change: (accounts: ErpAccount[]) => ErpAccount[] | null,
  profile?: { email?: string; name?: string },
): Promise<void> {
  const col = await usersCol();
  for (let attempt = 0; attempt < 5; attempt++) {
    const user = await col.findOne({ googleId });
    const current = user ? accountsOf(user).map((a) => ({ ...a })) : [];
    const next = change(current);
    if (next === null) return;
    const accounts = next.map(cleanAccount);
    const now = new Date();
    const { set, unset } = mirror(accounts);
    const $set: Partial<UserDoc> = {
      ...set,
      accounts,
      updatedAt: now,
      ...(profile?.email ? { email: profile.email } : {}),
      ...(profile?.name ? { name: profile.name } : {}),
    };
    if (!user) {
      await col.updateOne(
        { googleId },
        { $set: { ...$set, email: profile?.email ?? '' }, $setOnInsert: { googleId, createdAt: now } },
        { upsert: true },
      );
      return;
    }
    const res = await col.updateOne(
      { _id: user._id, updatedAt: user.updatedAt },
      Object.keys(unset).length > 0 ? { $set, $unset: unset } : { $set },
    );
    if (res.matchedCount === 1) return;
  }
  throw new Error('Could not save the account change. Try again.');
}

/** Link (or re-link) an ERP account with a password the ERP just accepted. */
export async function linkAccount(input: {
  googleId: string;
  email: string;
  name?: string;
  universityId: string;
  password: string;
  label?: string;
}): Promise<void> {
  const now = new Date();
  await mutateAccounts(
    input.googleId,
    (accounts) => {
      const i = accounts.findIndex((a) => a.universityId === input.universityId);
      const prev = i >= 0 ? accounts[i] : null;
      const stored = storedPassword(input.universityId, input.password);
      // Seals other deployments made stay, so entering the password here doesn't lock them out.
      const others = prev ? [prev.creds, ...(prev.otherSeals ?? [])].filter((x): x is string => Boolean(x) && !openPassword(input.universityId, x as string)) : [];
      const account: ErpAccount = {
        universityId: input.universityId,
        ...stored,
        ...(stored.creds && others.length ? { otherSeals: others } : {}),
        label: input.label?.trim() || prev?.label,
        addedAt: prev?.addedAt ?? now,
        needsPassword: false,
        lastError: null,
        lastSyncAt: now,
        ...(prev?.term ? { term: prev.term } : {}),
        ...(prev?.timings?.length ? { timings: prev.timings } : {}),
      };
      if (i >= 0) accounts[i] = account;
      else accounts.push(account);
      return accounts;
    },
    { email: input.email, name: input.name },
  );
}

export async function removeAccount(googleId: string, universityId: string): Promise<boolean> {
  let removed = false;
  await mutateAccounts(googleId, (accounts) => {
    const next = accounts.filter((a) => a.universityId !== universityId);
    removed = next.length !== accounts.length;
    return removed ? next : null;
  });
  return removed;
}

/** Make an account the primary one (first in the list, mirrored at top level). */
export async function makePrimary(googleId: string, universityId: string): Promise<boolean> {
  let found = false;
  await mutateAccounts(googleId, (accounts) => {
    const i = accounts.findIndex((a) => a.universityId === universityId);
    found = i >= 0;
    if (i <= 0) return null;
    const [a] = accounts.splice(i, 1);
    return [a, ...accounts];
  });
  return found;
}

/** Give an account a nickname, or clear it with null or an empty string. */
export async function setAccountLabel(googleId: string, universityId: string, label: string | null): Promise<boolean> {
  let found = false;
  const clean = label == null ? '' : cleanLabel(label);
  await mutateAccounts(googleId, (accounts) => {
    const i = accounts.findIndex((a) => a.universityId === universityId);
    found = i >= 0;
    if (i < 0) return null;
    const a = { ...accounts[i] };
    if (clean) a.label = clean;
    else delete a.label;
    accounts[i] = a;
    return accounts;
  });
  return found;
}

/** Choose the year and semester an account syncs (null: the newest term with attendance). */
export async function setAccountTerm(
  googleId: string,
  universityId: string,
  term: { academicyear: string; semesterid: string } | null,
): Promise<boolean> {
  let found = false;
  await mutateAccounts(googleId, (accounts) => {
    const i = accounts.findIndex((a) => a.universityId === universityId);
    found = i >= 0;
    if (i < 0) return null;
    const a = { ...accounts[i] };
    if (term) a.term = { academicyear: term.academicyear, semesterid: term.semesterid };
    else delete a.term;
    a.termChangedAt = new Date();
    accounts[i] = a;
    return accounts;
  });
  return found;
}

/** Save when each period starts and ends for an account, or forget them with null (or an empty list). */
export async function setAccountTimings(googleId: string, universityId: string, timings: PeriodTime[] | null): Promise<boolean> {
  let found = false;
  const clean = cleanTimings(timings ?? []);
  await mutateAccounts(googleId, (accounts) => {
    const i = accounts.findIndex((a) => a.universityId === universityId);
    found = i >= 0;
    if (i < 0) return null;
    const a = { ...accounts[i] };
    if (clean.length > 0) a.timings = clean;
    else delete a.timings;
    accounts[i] = a;
    return accounts;
  });
  return found;
}

/** Record the outcome of a sync on the account. */
export async function recordSync(
  googleId: string,
  universityId: string,
  outcome: { ok: true } | { ok: false; code: string; message: string; needsPassword?: boolean },
): Promise<void> {
  await mutateAccounts(googleId, (accounts) => {
    const i = accounts.findIndex((a) => a.universityId === universityId);
    if (i < 0) return null;
    const a = { ...accounts[i] };
    if (outcome.ok) {
      a.lastSyncAt = new Date();
      a.lastError = null;
      a.needsPassword = false;
    } else {
      a.lastError = { code: outcome.code, message: outcome.message, at: new Date() };
      if (outcome.needsPassword) a.needsPassword = true;
    }
    accounts[i] = a;
    return accounts;
  });
}

/** The per-user preferences (lib/prefs.ts) as the app reads them. */
export interface UserPrefs {
  lastInstructionDay: string | null;
  holidays: Holiday[];
  roomChanges: RoomChange[];
}

export function prefsOf(user: UserDoc | null): UserPrefs {
  return {
    lastInstructionDay: user?.lastInstructionDay ?? null,
    holidays: cleanHolidays(user?.holidays),
    roomChanges: cleanRoomChanges(user?.roomChanges),
  };
}

/**
 * Saves any of the per-user preferences. Lists are cleaned again here, whatever the
 * caller already did. False when the user has no document yet.
 */
export async function setPrefs(googleId: string, patch: Partial<UserPrefs>): Promise<boolean> {
  const $set: Partial<UserDoc> = { updatedAt: new Date() };
  if ('lastInstructionDay' in patch) $set.lastInstructionDay = patch.lastInstructionDay ?? null;
  if (patch.holidays) $set.holidays = cleanHolidays(patch.holidays);
  if (patch.roomChanges) $set.roomChanges = cleanRoomChanges(patch.roomChanges);
  const res = await (await usersCol()).updateOne({ googleId }, { $set });
  return res.matchedCount > 0;
}

/**
 * What the build before password encryption said when it met a saved password it could not
 * read. While the two deployments switch over, that build can meet a password the new one
 * sealed and pause the account with this message. Such a pause is lifted wherever the
 * password opens with this server's key: nothing was wrong with it.
 */
export const OLD_BUILD_UNREADABLE = 'Your ERP password was saved by an older version of Attenly and can’t be read here. Enter it once.';

/**
 * What the Nov–Dec 2026 builds wrote when a deployment couldn't decrypt a saved password. A
 * deployment with a different SESSION_SECRET paused the account for every site that way, so
 * the cron (on the other site) stopped too. Those pauses are lifted: unreadability is now
 * worked out per deployment (passwordUnreadableHere) and never stored.
 */
export const CANT_DECRYPT = 'Attenly can’t decrypt your saved ERP password anymore. Enter it once to resume syncing.';

const UNREADABLE_PAUSES = new Set([OLD_BUILD_UNREADABLE, CANT_DECRYPT, UNREADABLE_HERE]);

/** A pause written only because some deployment couldn't open the seal; the password itself was never rejected. */
export function pausedByUnreadableSeal(a: ErpAccount): boolean {
  return Boolean(a.needsPassword) && a.lastError?.code === 'needs_password' && UNREADABLE_PAUSES.has(a.lastError.message) && Boolean(a.creds || a.erpPass);
}

/** Lifts those pauses on one user's accounts; true when any was lifted. */
export async function liftOldBuildPauses(user: UserDoc): Promise<boolean> {
  if (!accountsOf(user).some(pausedByUnreadableSeal)) return false;
  let lifted = false;
  await mutateAccounts(user.googleId, (accounts) => {
    if (!accounts.some(pausedByUnreadableSeal)) return null;
    lifted = true;
    return accounts.map((a) => (pausedByUnreadableSeal(a) ? { ...a, needsPassword: false, lastError: null } : a));
  });
  return lifted;
}

/**
 * Seals every password an earlier build left in plain text, including accounts no sync
 * touches (paused ones). Cheap once done: the query then matches nothing. Returns how
 * many users were changed.
 */
export async function sealPlaintextPasswords(): Promise<number> {
  if (!canSealPasswords()) return 0;
  const col = await usersCol();
  const users = await col
    .find({ $or: [{ erpPass: { $exists: true } }, { 'accounts.erpPass': { $exists: true } }] }, { projection: { googleId: 1 } })
    .toArray();
  for (const u of users) await mutateAccounts(u.googleId, (accounts) => accounts);
  // And lifts the pauses the previous build left while both were live (see OLD_BUILD_UNREADABLE).
  const paused = await col.find({ 'accounts.lastError.message': { $in: [...UNREADABLE_PAUSES] } }).toArray();
  for (const u of paused) await liftOldBuildPauses(u);
  return users.length;
}

/** Every user with at least one linked account (for the backend sync). */
export async function usersWithAccounts(): Promise<WithId<UserDoc>[]> {
  return (await usersCol())
    .find({ $or: [{ 'accounts.0': { $exists: true } }, { erpUid: { $exists: true } }, { universityId: { $exists: true } }] })
    .toArray();
}

export { usersCol };
