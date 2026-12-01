/**
 * Theme mode toggle — switches between the system, light, and dark modes.
 */

import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/Stack';
import type { ThemeMode } from '@astryxdesign/core/theme';

import { useThemeMode } from '../theme/ThemeRoot';

const MODES: ReadonlyArray<{ mode: ThemeMode; label: string }> = [
  { mode: 'system', label: 'Auto' },
  { mode: 'light', label: 'Light' },
  { mode: 'dark', label: 'Dark' },
];

/**
 * ThemeModeToggle renders one button per colour mode.
 */
export function ThemeModeToggle() {
  const { mode, setMode } = useThemeMode();

  return (
    <HStack gap={1}>
      {MODES.map(({ mode: option, label }) => (
        <Button
          key={option}
          label={label}
          size="sm"
          variant={option === mode ? 'primary' : 'ghost'}
          onClick={() => {
            setMode(option);
          }}
        />
      ))}
    </HStack>
  );
}
