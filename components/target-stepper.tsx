'use client';

import { useState } from 'react';
import { Minus, Plus } from '@phosphor-icons/react';
import { TARGET_MAX, TARGET_MIN, cleanTarget } from '@/lib/math';

/** A whole-percent target (TARGET_MIN–TARGET_MAX): − and + a point at a time, or typed. */
export function TargetStepper({ value, onChange, labelledBy }: { value: number; onChange: (v: number) => void; labelledBy: string }) {
  const [text, setText] = useState(String(value));
  const [prev, setPrev] = useState(value);
  if (value !== prev) {
    setPrev(value);
    setText(String(value));
  }
  const commit = (raw: string) => {
    const t = cleanTarget(raw);
    if (t != null) onChange(t);
    setText(String(t ?? value));
  };
  return (
    <div className="flex items-center gap-1" role="group" aria-labelledby={labelledBy}>
      <button type="button" className="icon-btn press !h-10 !w-10" disabled={value <= TARGET_MIN} onClick={() => onChange(value - 1)} aria-label="One percent lower">
        <Minus size={15} weight="bold" aria-hidden />
      </button>
      <span className="relative inline-flex items-center">
        <input
          className="figure h-10 w-[64px] rounded-[10px] bg-transparent pr-4 text-center text-[20px] outline-none"
          inputMode="numeric"
          aria-labelledby={labelledBy}
          value={text}
          onChange={(e) => {
            const raw = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
            setText(raw);
            const n = Number(raw);
            if (raw && n >= TARGET_MIN && n <= TARGET_MAX) onChange(n);
          }}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit((e.target as HTMLInputElement).value);
          }}
        />
        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[14px] text-fg-3" aria-hidden>
          %
        </span>
      </span>
      <button type="button" className="icon-btn press !h-10 !w-10" disabled={value >= TARGET_MAX} onClick={() => onChange(value + 1)} aria-label="One percent higher">
        <Plus size={15} weight="bold" aria-hidden />
      </button>
    </div>
  );
}
