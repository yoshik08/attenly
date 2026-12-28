'use client';

import { Fragment, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { HoverCard } from './hover-card';

interface Found {
  photo: string | null;
  /** The name beside the photo on KL's page. */
  listedAs: string | null;
}

/** Answers for this visit, so a card opened again shows its photo at once. */
const known = new Map<string, Found>();

const TITLES = /^(dr|mr|mrs|ms|prof|er)\.?$/i;

function initials(name: string): string {
  const words = name.split(/[\s.]+/).filter((w) => w && !TITLES.test(w));
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] ?? '?').slice(0, 1)).toUpperCase();
}

/** The teacher's face, from KL's staff pages; asked for when the card opens. Initials until then, or when KL has none. */
function TeacherCard({ name }: { name: string }) {
  const [found, setFound] = useState<Found | null>(known.get(name) ?? null);
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
  useEffect(() => {
    if (known.has(name)) return;
    let gone = false;
    fetch(api(`/api/staff-photo?name=${encodeURIComponent(name)}`))
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const d = (await r.json()) as Found;
        known.set(name, d);
        if (!gone) setFound(d);
      })
      .catch(() => !gone && setState('failed'));
    return () => {
      gone = true;
    };
  }, [name]);

  const photo = state !== 'failed' ? found?.photo : null;
  const note = state === 'failed' ? 'Couldn’t load the photo' : !found ? 'Looking on KL’s staff pages…' : !found.photo ? 'No photo on KL’s staff pages' : `KL staff page: ${found.listedAs}`;
  return (
    <div className="w-[200px]">
      <div className="relative grid h-[220px] place-items-center overflow-hidden rounded-[14px] bg-raised">
        <span aria-hidden className="text-[44px] font-semibold text-fg-3">
          {initials(name)}
        </span>
        {photo && (
          // eslint-disable-next-line @next/next/no-img-element -- a small photo on KL's own site, loaded only when the card opens
          <img
            src={photo}
            alt={`${name}, from KL’s staff page`}
            referrerPolicy="no-referrer"
            onLoad={() => setState('shown')}
            onError={() => setState('failed')}
            className={`absolute inset-0 h-full w-full object-cover object-top transition-opacity duration-150 ${state === 'shown' ? 'opacity-100' : 'opacity-0'}`}
          />
        )}
      </div>
      <p className="mt-3 text-[15px] font-semibold leading-snug">{name}</p>
      <p className="mt-0.5 text-[12px] leading-snug text-fg-3" role="status">
        {note}
      </p>
    </div>
  );
}

/** Each teacher in a "Ravi Kumar, Sita Lakshmi" list, with their photo on hover. */
export function Teachers({ names }: { names: string }) {
  return names.split(', ').map((name, i, all) => (
    <Fragment key={name}>
      {i > 0 && ' '}
      {/* A list too long for its line breaks between names (or inside a very long one), never before a comma. */}
      <span className="whitespace-nowrap">
        <HoverCard label={name} card={<TeacherCard name={name} />} className="whitespace-normal">
          {name}
        </HoverCard>
        {i < all.length - 1 && ','}
      </span>
    </Fragment>
  ));
}
