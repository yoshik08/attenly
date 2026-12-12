/** Account nicknames (Settings → ERP accounts): pure, shared by the server and the browser. */

/** The longest nickname an account can have. */
export const LABEL_MAX = 40;

/** A nickname as it is saved: control characters dropped, spaces collapsed, trimmed; empty means none. */
export function cleanLabel(raw: string): string {
  // Whitespace first (tabs and line breaks become spaces), then any control character left.
  return raw.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, LABEL_MAX);
}
