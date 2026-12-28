'use client';

import { Fragment, useState } from 'react';
import { ArrowSquareOut } from '@/components/icons';
import { HoverCard } from './hover-card';

/** Google Images for a teacher at KL. Opened by the student, never fetched by Attenly: a name alone can match someone else. */
const googleImages = (name: string) => `https://www.google.com/search?${new URLSearchParams({ tbm: 'isch', q: `${name} KL University faculty` })}`;

const TITLES = /^(dr|mr|mrs|ms|prof|er)\.?$/i;

function initials(name: string): string {
  const words = name.split(/[\s.]+/).filter((w) => w && !TITLES.test(w));
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] ?? '?').slice(0, 1)).toUpperCase();
}

/** KL's own photo of the teacher when it has one, else their initials. */
function Face({ name, photo }: { name: string; photo?: string }) {
  const [failed, setFailed] = useState(false);
  if (photo && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a small photo on KL's site, loaded only when the card opens
      <img
        src={photo}
        alt={`${name}, from KL’s staff page`}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="h-24 w-20 shrink-0 rounded-[14px] bg-raised object-cover object-top"
      />
    );
  }
  return (
    <span aria-hidden className="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-raised text-[20px] font-semibold text-fg-2 hair">
      {initials(name)}
    </span>
  );
}

/** Each teacher in a "Ravi Kumar, Sita Lakshmi" list, with a card on hover. */
export function Teachers({ names, photos }: { names: string; photos?: Record<string, string> }) {
  return names.split(', ').map((name, i) => (
    <Fragment key={name}>
      {i > 0 && ', '}
      <HoverCard
        label={name}
        href={googleImages(name)}
        card={
          <div className="flex items-center gap-3.5">
            <Face name={name} photo={photos?.[name]} />
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold leading-snug">{name}</span>
              <a href={googleImages(name)} target="_blank" rel="noreferrer" className="link mt-1 inline-flex items-center gap-1 text-[13px]">
                Photos on Google <ArrowSquareOut size={13} aria-hidden />
              </a>
            </span>
          </div>
        }
      >
        {name}
      </HoverCard>
    </Fragment>
  ));
}
