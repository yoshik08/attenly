/**
 * The data the visual tests show, made once with the app's own sync and records code against
 * the mock ERP (localhost) and committed as tests/quality/visual/data.json, so every
 * screenshot run, on any branch, renders exactly the same account at exactly the same time.
 *
 *   npx tsx tests/quality/visual/make-data.mts
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PORT = 4195;
process.env.ERP_BASE = `http://localhost:${PORT}`;
process.env.PROGRAM_SITE_URL = `http://localhost:${PORT}/__program/y{batch}btech/`;
process.env.SESSION_SECRET = 'd4'.repeat(32);
const mock = spawn(process.execPath, [join(root, 'tests/mock-erp/server.mjs'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
await once(mock.stdout!, 'data');
try {
  const { autoLogin, pullAll } = await import('../../../lib/erp/full-sync');
  const { readRecord } = await import('../../../lib/erp/records');
  const { snapshotFromPull } = await import('../../../lib/local-snapshot');
  const { RECORD_SETS } = await import('../../../lib/record-sets');
  const id = '9900000001';
  const session = await autoLogin(id, 'kl-test-pass');
  const data = await pullAll(session, undefined, { registers: true });
  const snapshot = snapshotFromPull(id, data, session.termOptions, null);
  const records: Record<string, unknown> = {};
  for (const set of RECORD_SETS) {
    try {
      records[set] = await readRecord(session, set);
    } catch (e) {
      console.warn(`${set}: ${e instanceof Error ? e.message : e}`);
    }
  }
  // The clock the screenshots run at: a weekday morning shortly after this sync.
  const now = new Date(data.syncedAt);
  writeFileSync(join(root, 'tests/quality/visual/data.json'), `${JSON.stringify({ madeAt: now.toISOString(), account: id, snapshot, records }, null, 1)}\n`);
  console.log(`wrote data.json: ${snapshot.attendance.length} courses, ${snapshot.classes.length} classes, records ${Object.keys(records).join(', ')}`);
} finally {
  mock.kill();
}
