/**
 * The Chyme theme — milk surfaces, logo-orange accent.
 *
 * The theme extends Astryx's Neutral theme so every Astryx component keeps
 * working, then re-seats the identity of the product:
 *
 * - Milk: warm, low-contrast surfaces that let content carry the page.
 * - Logo orange: the mark ships #F86800. That orange is the accent — the
 *   light-mode value is deepened so it keeps a 4.6:1 contrast on milk; the
 *   dark-mode value is the artwork's orange itself.
 *
 * Typography pairs Figtree (interface) with Instrument Serif (editorial).
 */

import { defineTheme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral';

import { solarIconRegistry } from './icons';

/** Milk surfaces, light mode. */
const milkLight = {
  body: '#FAF6EE',
  surface: '#FFFCF7',
  muted: '#F2EDE1',
  popover: '#FFFFFF',
} as const;

/** Milk surfaces, dark mode: warm charcoal rather than neutral grey. */
const milkDark = {
  body: '#100D0A',
  surface: '#17130F',
  muted: '#221C16',
  popover: '#1D1813',
} as const;

/**
 * Logo-orange accent: the artwork's hue. The light-mode value is deepened
 * (#BC4E00) so it keeps a 4.6:1 contrast on milk surfaces and carries white
 * button labels; the dark-mode value is the mark's orange itself, paired
 * with dark text.
 */
const accentLight = '#BC4E00';
const accentDark = '#F86800';

/**
 * Orange accent for icons: the artwork's own orange (the mark ships #F86800).
 * The light-mode value is deepened so accented icons keep a 4:1 contrast on
 * milk surfaces; the dark-mode value is the artwork's orange itself.
 */
const orangeLight = '#CB5500';
const orangeDark = '#F86800';

const withAlpha = (color: string, alpha: string) => `${color}${alpha}`;

export const chymeTheme = defineTheme({
  name: 'chyme',
  extends: neutralTheme,

  typography: {
    scale: { base: 15, ratio: 1.2 },
    body: {
      family: 'Figtree',
      fallbacks:
        '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
      weight: 'normal',
    },
    // Instrument Serif is an editorial face: it ships at 400 only, so every
    // heading level stays regular to avoid a synthesised (faux) bold.
    heading: {
      family: 'Instrument Serif',
      fallbacks: 'Georgia, "Times New Roman", serif',
      weight: 'normal',
      weights: {
        1: 'normal',
        2: 'normal',
        3: 'normal',
        4: 'normal',
        5: 'normal',
        6: 'normal',
      },
    },
    code: {
      family: 'ui-monospace',
      fallbacks: '"SF Mono", Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    },
  },

  // Motion stays close to the product's "calm" brief: fast enough to feel
  // responsive, slow enough to stay readable.
  motion: { fast: 120, medium: 260, slow: 620, ratio: 0.75 },

  tokens: {
    // Surfaces — milk
    '--color-background-body': [milkLight.body, milkDark.body],
    '--color-background-surface': [milkLight.surface, milkDark.surface],
    '--color-background-card': [milkLight.surface, milkDark.surface],
    '--color-background-popover': [milkLight.popover, milkDark.popover],
    '--color-background-muted': [milkLight.muted, milkDark.muted],

    // Accent — the logo's orange
    '--color-accent': [accentLight, accentDark],
    '--color-accent-muted': ['#FBE7D3', '#3A2412'],
    '--color-on-accent': ['#FFFFFF', '#241103'],
    '--color-text-accent': [accentLight, accentDark],
    '--color-icon-accent': [orangeLight, orangeDark],

    // Text
    '--color-text-primary': ['#1A1611', '#F5EFE4'],
    '--color-text-secondary': ['#5C5446', '#B6AC9B'],
    '--color-text-disabled': ['#8B8375', '#7E7666'],
    '--color-on-dark': '#FAF6EE',
    '--color-on-light': '#1A1611',

    // Status — warm enough to sit beside the logo orange without competing with it.
    '--color-info': ['#2F6E8C', '#8FC4E0'],
    '--color-info-muted': ['#E3EEF3', '#1E2F38'],
    '--color-on-info': ['#FFFFFF', '#10222B'],
    '--color-text-info': ['#2A5F79', '#8FC4E0'],

    '--color-success': ['#1F7A33', '#6FCF7F'],
    '--color-success-muted': ['#E4F1E4', '#1C3020'],
    '--color-on-success': ['#FFFFFF', '#0F2313'],
    '--color-text-success': ['#1B6A2C', '#6FCF7F'],

    '--color-warning': ['#B4820A', '#F5C518'],
    '--color-warning-muted': ['#F7EDD6', '#332912'],
    '--color-on-warning': ['#FFFFFF', '#241B07'],
    '--color-text-warning': ['#8F6606', '#F5C518'],

    '--color-error': ['#B3261E', '#FF7A70'],
    '--color-error-muted': ['#F8E4E2', '#3A1C19'],
    '--color-on-error': ['#FFFFFF', '#2A0F0C'],
    '--color-text-error': ['#9A2019', '#FF7A70'],

    // Borders and overlays
    '--color-border': [withAlpha('#1A1611', '1F'), withAlpha('#F5EFE4', '24')],
    '--color-border-emphasized': ['#E5DED0', '#342D24'],
    '--color-neutral': [withAlpha('#1A1611', '0F'), withAlpha('#F5EFE4', '1A')],
    '--color-overlay': [withAlpha('#1A1611', '80'), withAlpha('#0A0806', 'CC')],
    '--color-overlay-hover': [withAlpha('#1A1611', '0D'), withAlpha('#F5EFE4', '0D')],
    '--color-overlay-pressed': [withAlpha('#1A1611', '1A'), withAlpha('#F5EFE4', '1A')],

    // Icons and effects follow the text ramp.
    '--color-icon-primary': ['#1A1611', '#F5EFE4'],
    '--color-icon-secondary': ['#5C5446', '#B6AC9B'],
    '--color-icon-disabled': ['#8B8375', '#7E7666'],
    '--color-skeleton': ['#E7E0D2', '#2C261F'],
    '--color-shadow': [withAlpha('#1A1611', '1A'), withAlpha('#000000', '4D')],
    '--color-tint-hover': ['#1A1611', '#F5EFE4'],

    // Radius — a touch rounder than Neutral, warm rather than technical.
    '--radius-inner': '0.375rem',
    '--radius-element': '0.625rem',
    '--radius-container': '0.875rem',
    '--radius-page': '1.5rem',
    '--radius-chat': '1.75rem',
  },

  icons: solarIconRegistry,
});
