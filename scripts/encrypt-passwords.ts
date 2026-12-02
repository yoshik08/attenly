/**
 * One-off: encrypt every ERP password still stored unencrypted (`erpPass`) in
 * skipwise.users, top level and per account, as `erpPassEnc`, and drop `erpPass`.
 * Accounts that sync convert on their own; this also covers paused accounts.
 *
 *   MONGODB_URI=… ERP_PASSWORD_KEY=… npm run encrypt-passwords -- --dry-run
 *   MONGODB_URI=… ERP_PASSWORD_KEY=… npm run encrypt-passwords
 *
 * Use the same ERP_PASSWORD_KEY as the deployments, or nobody's password will open.
 * Each user document is updated only if it hasn't changed since it was read.
 */
import { MongoClient } from 'mongodb';
import { decryptPassword, encryptPassword } from '../lib/db/password-crypto';
import type { UserDoc } from '../lib/db/users';

const dryRun = process.argv.includes('--dry-run');

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('Set MONGODB_URI.');
  if (!process.env.ERP_PASSWORD_KEY) throw new Error('Set ERP_PASSWORD_KEY to the deployments’ key.');
  // Fail before touching anything if the key is malformed or doesn't round-trip.
  if (decryptPassword(encryptPassword('check'))?.password !== 'check') throw new Error('ERP_PASSWORD_KEY does not work.');

  const client = await MongoClient.connect(uri);
  try {
    const col = client.db('skipwise').collection<UserDoc>('users');
    const docs = await col.find({ $or: [{ erpPass: { $exists: true } }, { 'accounts.erpPass': { $exists: true } }] }).toArray();
    let converted = 0;
    let skipped = 0;
    for (const doc of docs) {
      const $set: Record<string, unknown> = {};
      const $unset: Record<string, ''> = {};
      if (doc.erpPass) {
        $set.erpPassEnc = encryptPassword(doc.erpPass);
        $unset.erpPass = '';
      }
      if (doc.accounts?.some((a) => a.erpPass)) {
        $set.accounts = doc.accounts.map(({ erpPass, ...a }) =>
          erpPass ? { ...a, erpPassEnc: encryptPassword(erpPass) } : a,
        );
      }
      if (dryRun) {
        converted++;
        continue;
      }
      const res = await col.updateOne({ _id: doc._id, updatedAt: doc.updatedAt }, { $set: { ...$set, updatedAt: new Date() }, $unset });
      if (res.matchedCount === 1) converted++;
      else skipped++;
    }
    console.log(
      dryRun
        ? `${converted} user document(s) hold unencrypted passwords. Run without --dry-run to encrypt them.`
        : `Encrypted passwords in ${converted} user document(s).${skipped ? ` ${skipped} changed meanwhile; run again.` : ''}`,
    );
  } finally {
    await client.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
