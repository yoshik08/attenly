/**
 * An on/off switch. The control is the browser's own checkbox, invisible over the drawing: with
 * `switch` on it an iPhone gives its native tick when it is tapped, the only feedback Safari has.
 */
export function Switch({ checked, onChange, labelledBy }: { checked: boolean; onChange: (on: boolean) => void; labelledBy: string }) {
  // Safari's attribute; React and other browsers pass it by.
  const native = { switch: '' };
  return (
    <span className="switch press" data-on={checked}>
      <input
        {...native}
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        aria-labelledby={labelledBy}
        className="absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0"
      />
    </span>
  );
}
