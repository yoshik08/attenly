/**
 * One side of the upgrade check, with the checkout in the current directory:
 *   npx tsx <path>/tests/quality/upgrade/run.mts produce <out.json>   the state this code leaves
 *   npx tsx <path>/tests/quality/upgrade/run.mts consume <in.json>    read state with this code
 * Each run uses its own disposable MongoDB. tests/quality/upgrade.test.ts drives it, and
 * scripts/quality/upgrade-check.sh runs it between two git refs.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { consume, produce, type State } from './state.mjs';

const [mode, file] = process.argv.slice(2);
if (!['produce', 'consume'].includes(mode ?? '') || !file) {
  console.error('usage: run.mts produce|consume <file>');
  process.exit(2);
}
process.env.MONGOMS_VERSION ??= '7.0.24';
const root = process.cwd();
const mongo = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongo.getUri();
const client = await MongoClient.connect(mongo.getUri());
try {
  const db = client.db('skipwise');
  if (mode === 'produce') {
    let label = root;
    try {
      label = execSync('git rev-parse HEAD', { cwd: root }).toString().trim();
    } catch {}
    writeFileSync(file, JSON.stringify(await produce(root, db, label), null, 1));
    console.log(`produced ${file} with ${label}`);
  } else {
    const state = JSON.parse(readFileSync(file, 'utf8')) as State;
    const checked = await consume(root, db, state);
    console.log(`consumed state from ${state.producedBy}: ${checked.join('; ')}`);
  }
} finally {
  await client.close();
  await (await (globalThis as { __attenlyMongo?: Promise<MongoClient> }).__attenlyMongo)?.close();
  await mongo.stop();
}
