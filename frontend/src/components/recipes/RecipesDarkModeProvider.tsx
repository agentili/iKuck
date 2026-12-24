import { useEffect, useRef } from 'react';
import { DARK_THEME_COLOR, LIGHT_THEME_COLOR } from '../../domain/colorTheme';

interface RecipesDarkModeProviderProps {
  children: React.ReactNode;
  enabled?: boolean;
}

/**
 * Provider that forces dark mode for the Recipes flow (cinematographic dark theme C).
 * Saves the current theme on mount, forces dark, restores on unmount.
 * Uses the design tokens' dark mode (single source of truth) via html[data-theme='dark'].
 */
export default function RecipesDarkModeProvider({
  children,
  enabled = true,
}: RecipesDarkModeProviderProps) {
  const previousThemeRef = useRef<string | null>(null);
  const wasSystemRef = useRef(false);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;

    const html = document.documentElement;
    const currentTheme = html.dataset.theme ?? null;
    const preference = window.localStorage.getItem('ikuck-color-theme');

    // Save current state
    previousThemeRef.current = currentTheme;
    wasSystemRef.current = preference === 'system' || preference === null;

    // Force dark mode for Recipes flow
    html.dataset.theme = 'dark';

    // Update theme-color meta tag for dark mode
    const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColor) {
      const paletteColor = window.getComputedStyle(html)
        .getPropertyValue('--ik-palette-page').trim();
      themeColor.content = paletteColor || DARK_THEME_COLOR;
    }

    return () => {
      // Restore previous theme
      if (previousThemeRef.current !== null) {
        html.dataset.theme = previousThemeRef.current;
      } else {
        html.removeAttribute('data-theme');
      }

      // Restore theme-color meta tag
      const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      if (themeColor) {
        const restoredTheme = previousThemeRef.current ?? (wasSystemRef.current
          ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
          : 'light');
        const paletteColor = window.getComputedStyle(html)
          .getPropertyValue(restoredTheme === 'dark' ? '--ik-palette-page' : '--ik-palette-accent').trim();
        themeColor.content = paletteColor || (restoredTheme === 'dark' ? DARK_THEME_COLOR : LIGHT_THEME_COLOR);
      }
    };
  }, [enabled]);

  return <>{children}</>;
}