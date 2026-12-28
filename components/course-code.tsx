'use client';

import { HoverCard } from './hover-card';
import { fmtCredits, type CourseFacts } from '@/lib/course-facts';
import { COMPONENT_LABELS } from '@/lib/math';

/** A course code with its card on hover: the student's section per class type, and the credits. */
export function CourseCode({ code, facts }: { code: string; facts: CourseFacts }) {
  const { sections, credits, approx } = facts;
  // One section for every class type is said once.
  const same = sections.length > 0 && sections.every((s) => s.section === sections[0].section);
  const rows = same ? [{ label: 'Section', value: sections[0].section }] : sections.map((s) => ({ label: `${COMPONENT_LABELS[s.k]} section`, value: s.section }));
  return (
    <HoverCard
      label={`${code}: section and credits`}
      className="mono text-[12px] text-fg-3"
      card={
        <>
          <dl className="grid grid-cols-[auto_auto] items-baseline gap-x-6 gap-y-1.5">
            {(rows.length > 0 ? rows : [{ label: 'Section', value: '—' }]).map((r) => (
              <div key={r.label} className="contents">
                <dt className="text-fg-2">{r.label}</dt>
                <dd className="mono text-right font-semibold">{r.value}</dd>
              </div>
            ))}
            <dt className="text-fg-2">Credits</dt>
            <dd className="text-right font-semibold tnum">{credits == null ? '—' : `${approx ? '≈' : ''}${fmtCredits(credits)}`}</dd>
          </dl>
          {approx && <p className="mt-2 text-[12px] text-fg-3">Credits worked out from your weekly hours.</p>}
        </>
      }
    >
      {code}
    </HoverCard>
  );
}
