'use client';

/** Settings → Theme. */
import { Segmented } from '@/components/segmented';
import { useTheme } from '@/components/theme';
import type { Theme } from '@/lib/theme';
import { Section } from './controls';

const THEME_NOTES: Record<Theme, string> = {
  dark: 'Default.',
  light: 'Warm cream. Easier on the eyes in daylight.',
  oled: 'Pure black. Saves battery on OLED screens.',
};

/** Dark (the default), light or OLED, for this device. */
export function ThemeSection() {
  const [theme, setTheme] = useTheme();
  return (
    <Section id="theme" title="Theme" note="On this device.">
      <div className="card p-4 sm:p-5">
        <Segmented
          label="Theme"
          value={theme}
          onChange={setTheme}
          stretch
          options={[
            { value: 'dark', label: 'Dark', aria: 'Dark (default)' },
            { value: 'light', label: 'Light' },
            { value: 'oled', label: 'OLED' },
          ]}
        />
        <p className="mt-3 text-[13.5px] text-fg-2 pretty" aria-live="polite">
          {THEME_NOTES[theme]}
        </p>
      </div>
    </Section>
  );
}
