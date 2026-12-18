'use client';

/** Settings → Room changes. */
import { Fragment, useMemo, useState } from 'react';
import { useStoreData } from '@/components/store';
import { ROOM_MAX, roomKey, type RoomChange } from '@/lib/prefs';
import { Section } from './controls';

/** Every room on the timetable: the room as the ERP has it (left) and the room it is now (right, blank until typed). */
export function RoomChangesSection() {
  const { snapshot, roomChanges, setRoomChanges } = useStoreData();
  const rooms = useMemo(() => {
    const seen = new Map<string, string>();
    for (const d of snapshot?.timetable ?? []) {
      for (const p of d.periods) {
        const room = p.room.replace(/\s+/g, ' ').trim();
        if (room && !seen.has(roomKey(room))) seen.set(roomKey(room), room);
      }
    }
    return [...seen.values()].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
  }, [snapshot]);
  const saved = useMemo(() => new Map(roomChanges.map((c) => [roomKey(c.current), c.updated])), [roomChanges]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null);

  const valueOf = (room: string) => draft[roomKey(room)] ?? saved.get(roomKey(room)) ?? '';
  const dirty = rooms.some((r) => valueOf(r).trim() !== (saved.get(roomKey(r)) ?? ''));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !dirty) return;
    setBusy('save');
    setError(null);
    // Rooms on the timetable take what is typed; changes for rooms it no longer lists are kept.
    const onTimetable = new Set(rooms.map(roomKey));
    const list: RoomChange[] = roomChanges.filter((c) => !onTimetable.has(roomKey(c.current)));
    for (const r of rooms) {
      const updated = valueOf(r).trim();
      if (updated) list.push({ current: r, updated });
    }
    const res = await setRoomChanges(list);
    if (res.ok) setDraft({});
    else setError(res.error ?? 'Could not save that.');
    setBusy(null);
  };

  const reset = async () => {
    if (busy) return;
    setBusy('reset');
    setError(null);
    const res = await setRoomChanges([]);
    if (res.ok) setDraft({});
    else setError(res.error ?? 'Could not reset that.');
    setBusy(null);
  };

  return (
    <Section
      id="room-changes"
      title="Room changes"
      note="Class moved? Type the new room next to the old one. Leave blank to keep it."
    >
      {rooms.length === 0 ? (
        <p className="text-[14px] text-fg-2">Rooms can be changed once your timetable has synced.</p>
      ) : (
        <form onSubmit={save} className="card p-4 sm:p-5" noValidate>
          <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
            <p className="label !mb-0">Current room</p>
            <p className="label !mb-0">Updated room</p>
            {rooms.map((r) => (
              <Fragment key={roomKey(r)}>
                <div className="flex min-h-[44px] items-center">
                  <span className="mono truncate text-[14px] font-medium" title={r}>
                    {r}
                  </span>
                </div>
                <input
                  className="field"
                  value={valueOf(r)}
                  onChange={(e) => setDraft((d) => ({ ...d, [roomKey(r)]: e.target.value }))}
                  maxLength={ROOM_MAX}
                  aria-label={`Updated room for ${r}`}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Fragment>
            ))}
          </div>
          {error && (
            <p role="alert" className="mt-3 text-[14px] text-det">
              {error}
            </p>
          )}
          <button type="submit" className="btn btn-primary btn-lg press mt-4 w-full" disabled={!dirty || busy !== null}>
            {busy === 'save' ? 'Saving…' : 'Save rooms'}
          </button>
        </form>
      )}
      <div className="card mt-3 flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
        <div className="min-w-0">
          <p className="text-[15px] font-semibold">Reset rooms</p>
          <p className="mt-0.5 text-[13px] text-fg-2">Back to the rooms your timetable lists.</p>
        </div>
        <button type="button" className="btn btn-sm press" disabled={roomChanges.length === 0 || busy !== null} onClick={() => void reset()}>
          {busy === 'reset' ? 'Resetting…' : 'Reset rooms'}
        </button>
      </div>
    </Section>
  );
}
