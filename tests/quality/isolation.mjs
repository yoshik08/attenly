/**
 * Preloaded into every test process (`node --import`, see package.json `test:guarded` and the
 * quality workflow): tests may only talk to this machine. Any fetch() to another host and any
 * MongoDB client for a non-local server throws before a byte leaves, so a missing or leaked
 * environment variable can never reach the real ERP, KL's programme sites or a real database.
 *
 * Set ATTENLY_TEST_ALLOW_HOSTS (comma-separated) only for a deliberate, documented exception.
 */
import { createRequire } from 'node:module';

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const extra = new Set(
  (process.env.ATTENLY_TEST_ALLOW_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean),
);
export const allowedHost = (host) => LOCAL.has(host) || extra.has(host);

export class IsolationError extends Error {
  constructor(what) {
    super(`[test isolation] refused ${what}: tests may only reach localhost (tests/quality/isolation.mjs)`);
    this.name = 'IsolationError';
  }
}

const realFetch = globalThis.fetch;
globalThis.fetch = async function guardedFetch(input, init) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
  if (!allowedHost(url.hostname)) throw new IsolationError(`fetch to ${url.hostname}`);
  return realFetch(input, init);
};

/** Hosts in a mongodb:// or mongodb+srv:// URI. */
export function mongoHosts(uri) {
  const m = /^mongodb(\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/.exec(String(uri));
  if (!m) return [];
  if (m[1]) return [m[2]]; // +srv always names a DNS record, never local
  return m[2].split(',').map((h) => h.replace(/:\d+$/, ''));
}

try {
  const require = createRequire(import.meta.url);
  const { MongoClient } = require('mongodb');
  const connect = MongoClient.prototype.connect;
  MongoClient.prototype.connect = function guardedConnect(...args) {
    const uri = this.s?.url ?? this.options?.hosts?.map((h) => `mongodb://${h}`).join(',') ?? '';
    const hosts = mongoHosts(uri);
    const bad = uri.startsWith('mongodb+srv:') ? hosts : hosts.filter((h) => !allowedHost(h));
    if (hosts.length === 0 || bad.length > 0) return Promise.reject(new IsolationError(`MongoDB at ${bad.join(',') || 'an unknown host'}`));
    return connect.apply(this, args);
  };
} catch {
  /* mongodb not installed in this checkout: nothing to guard */
}

if (process.env.MONGODB_URI && mongoHosts(process.env.MONGODB_URI).some((h) => !allowedHost(h))) {
  throw new IsolationError('a non-local MONGODB_URI in the environment');
}
