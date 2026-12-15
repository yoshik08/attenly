'use client';

import { Moon, Sun } from '@phosphor-icons/react';
import { useTheme, type Theme } from './theme';
import { cn } from './cn';

/**
 * The top-right theme button: one round button that flips light and dark on each click. Its icon
 * is the theme it switches to (a sun in dark, a moon in light). Dark and light only: OLED stays a
 * Settings choice, and from OLED it goes to light.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const [theme, setTheme] = useTheme();
  const light = theme === 'light';
  const next: Theme = light ? 'dark' : 'light';
  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      aria-label={light ? 'Switch to dark mode' : 'Switch to light mode'}
      title={light ? 'Dark mode' : 'Light mode'}
      data-testid="theme-toggle"
      className={cn('theme-btn press', className)}
    >
      {light ? <Moon size={17} weight="bold" aria-hidden /> : <Sun size={18} weight="bold" aria-hidden />}
    </button>
  );
}
