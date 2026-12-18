/**
 * Saves of one preference that can overlap (two quick edits of the holidays list, say): each
 * is shown at once, sent only after the one before it answered, so the server stores them in
 * the order they were made; and only the newest decides what is shown when they answer. A
 * failed save goes back to the last value the server confirmed, never to an older one or to
 * the value of another save that failed, and a late answer never replaces a newer edit.
 *
 * Pure apart from the callbacks: the store gives it what is shown now, how to show a value
 * and how to send one.
 */
export type SaveAnswer<V> = { ok: true; saved: V } | { ok: false; error: string };

export function serialSaves<V>() {
  const keys = new Map<string, { seq: number; pending: number; base: V | undefined; tail: Promise<unknown> }>();
  return async function save(
    key: string,
    value: V,
    io: { current: () => V; show: (v: V) => void; send: (v: V) => Promise<SaveAnswer<V>> },
  ): Promise<SaveAnswer<V>> {
    let k = keys.get(key);
    if (!k) keys.set(key, (k = { seq: 0, pending: 0, base: undefined, tail: Promise.resolve() }));
    const entry = k;
    // Nothing in flight: what is shown now is what the server has.
    if (entry.pending === 0) entry.base = io.current();
    const mine = ++entry.seq;
    entry.pending++;
    io.show(value);
    const run = entry.tail.then(() => io.send(value));
    entry.tail = run.catch(() => undefined);
    let answer: SaveAnswer<V>;
    try {
      answer = await run;
    } catch (e) {
      answer = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    entry.pending--;
    const newest = mine === entry.seq;
    if (answer.ok) {
      entry.base = answer.saved;
      if (newest && answer.saved !== value) io.show(answer.saved);
    } else if (newest) {
      io.show(entry.base as V);
    }
    return answer;
  };
}
