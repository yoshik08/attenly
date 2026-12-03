/**
 * The app's look, per device: dark (the default), light (dark inverted) or OLED (true
 * black everywhere with white text). It sets data-theme on <html>; app/globals.css holds
 * the palettes. THEME_SCRIPT applies the saved choice before the first paint, so a light
 * page never flashes black on load. No React here: the root layout (a server component)
 * inlines the script.
 */
export type Theme = 'dark' | 'light' | 'oled';

export const THEMES: Theme[] = ['dark', 'light', 'oled'];
export const THEME_KEY = 'attenly:theme';

/** The browser chrome's colour (status bar, Android task switcher) for each theme. */
export const THEME_COLOR: Record<Theme, string> = { dark: '#000000', light: '#ffffff', oled: '#000000' };

export function isTheme(v: unknown): v is Theme {
  return v === 'dark' || v === 'light' || v === 'oled';
}

/** Runs inline in <head>, before anything paints. Kept in sync with applyTheme (components/theme.ts). */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('${THEME_KEY}');if(t!=='light'&&t!=='oled')return;var d=document.documentElement;d.setAttribute('data-theme',t);d.style.colorScheme=t==='light'?'light':'dark';var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',t==='light'?'${THEME_COLOR.light}':'${THEME_COLOR.oled}')}catch(e){}})();`;
