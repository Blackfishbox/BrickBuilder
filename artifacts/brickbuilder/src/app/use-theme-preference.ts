import { useEffect, useState } from 'react';
import {
  type ColorTheme, type ColorThemePreference, applyColorTheme, readColorTheme, readSystemColorTheme,
  watchSystemColorTheme,
} from '@/platform/color-theme';

/** Chosen appearance; "system" follows the device. */
export function useThemePreference() {
  const [themePreference, setThemePreference] = useState<ColorThemePreference>(readColorTheme);
  const [systemTheme, setSystemTheme] = useState<ColorTheme>(readSystemColorTheme);
  const theme = themePreference === "system" ? systemTheme : themePreference;
  useEffect(() => watchSystemColorTheme(setSystemTheme), []);
  useEffect(() => { applyColorTheme(themePreference, document, undefined, systemTheme); }, [themePreference, systemTheme]);
  return {
    theme, themePreference, setThemePreference,
  };
}

export type ThemePreference = ReturnType<typeof useThemePreference>;
