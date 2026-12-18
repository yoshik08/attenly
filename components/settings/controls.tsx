'use client';

/** The pieces every Settings section is built from: a titled section, a two-step confirm, a select, a number field. */
import { useEffect, useState } from 'react';
import { CaretDown, Trash } from '@/components/icons';

export function Section({ id, title, children, note }: { id?: string; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 pt-10">
      <h2 className="h2 text-[18px]">{title}</h2>
      {note && <p className="mt-1.5 max-w-[62ch] text-[13.5px] leading-relaxed text-fg-2 pretty">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** A two-step destructive button: the first tap arms it, the second confirms. */
export function ConfirmButton({ label, confirm, onConfirm, busy }: { label: string; confirm: string; onConfirm: () => void; busy?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 5000);
    return () => window.clearTimeout(t);
  }, [armed]);
  return (
    <button
      type="button"
      className="btn btn-danger btn-sm press"
      data-armed={armed}
      disabled={busy}
      onClick={() => (armed ? (setArmed(false), onConfirm()) : setArmed(true))}
    >
      <Trash size={15} aria-hidden />
      {busy ? 'Removing…' : armed ? confirm : label}
    </button>
  );
}

export function Select({
  id,
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { id: string; label: string }[];
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        <select
          id={id}
          className="field appearance-none pr-10"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        >
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
        <CaretDown size={16} className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-fg-2" aria-hidden />
      </div>
    </div>
  );
}

/** What a target means against the college's fixed bands. */
export function targetNote(t: number): string {
  if (t >= 85) return `Budgets aim at ${t}%${t > 85 ? ', above the 85% safe line' : ''}: a course under it can still be condoned down to 75%.`;
  if (t >= 75) return `Budgets aim at ${t}%: ${t === 75 ? 'the condonation floor' : 'inside the condonation band'}, with detention below 65%.`;
  return `Budgets aim at ${t}%: below the 75% condonation line, so a course on target still needs a medical certificate${t < 65 ? ' and is detained under 65%' : ''}.`;
}

/** A whole-percent target, TARGET_MIN–TARGET_MAX, one step at a time or typed. */

export function NumberField({
  id,
  label,
  value,
  onCommit,
  min,
  max,
  hint,
}: {
  id: string;
  label: string;
  value: number;
  onCommit: (v: number) => void;
  min: number;
  max: number;
  hint?: string;
}) {
  const [text, setText] = useState(String(value));
  const [prev, setPrev] = useState(value);
  if (value !== prev) {
    setPrev(value);
    setText(String(value));
  }
  const n = Number(text);
  const valid = text.trim() !== '' && Number.isFinite(n) && n >= min && n <= max;
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="field tnum"
        inputMode="decimal"
        value={text}
        aria-invalid={valid ? undefined : true}
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value);
          if (e.target.value.trim() !== '' && Number.isFinite(v) && v >= min && v <= max) onCommit(v);
        }}
        onBlur={() => {
          if (!valid) setText(String(value));
        }}
      />
      {hint && <p className="mt-1.5 text-[12px] text-fg-3">{hint}</p>}
    </div>
  );
}
