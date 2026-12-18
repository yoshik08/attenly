/** Attenly's mark: a filled dot and a ring. */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="8" cy="12" r="5.25" className="fill-fg" />
      <circle cx="17.25" cy="12" r="3.4" fill="none" className="stroke-safe" strokeWidth="1.9" />
    </svg>
  );
}
