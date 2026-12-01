/**
 * Theme root — binds the built Chyme theme to the application and keeps the
 * colour mode in one place so any component can switch it.
 */

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { Theme, type ThemeMode } from '@astryxdesign/core/theme';

import { chymeTheme } from './generated/chyme.js';

interface ThemeModeContextValue {
  /** The active colour mode: 'system', 'light', or 'dark'. */
  mode: ThemeMode;
  /** Sets the colour mode. */
  setMode: (mode: ThemeMode) => void;
}

const ThemeModeContext = createContext<ThemeModeContextValue | null>(null);

/**
 * ChymeThemeProvider renders the application inside the Chyme theme.
 */
export function ChymeThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>('system');
  const value = useMemo<ThemeModeContextValue>(() => ({ mode, setMode }), [mode]);

  return (
    <ThemeModeContext.Provider value={value}>
      <Theme theme={chymeTheme} mode={mode}>
        {children}
      </Theme>
    </ThemeModeContext.Provider>
  );
}

/**
 * useThemeMode returns the colour mode and a setter for it.
 */
export function useThemeMode(): ThemeModeContextValue {
  const value = useContext(ThemeModeContext);
  if (!value) {
    throw new Error('useThemeMode must be used inside ChymeThemeProvider');
  }
  return value;
}
