import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

import App from './App';
import { ChymeThemeProvider } from './theme/ThemeRoot';

/**
 * A render smoke test: it catches a broken component contract or a missing
 * theme token without asserting on markup that is still moving.
 */
describe('App', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('renders the landing page at the root', () => {
    const { container } = render(
      <ChymeThemeProvider>
        <App />
      </ChymeThemeProvider>,
    );

    // The headline is revealed a word at a time, so it is read from the
    // heading rather than from a single text node.
    const heading = container.querySelector('h1');
    expect(heading?.textContent).toContain('Every model you can reach.');
    expect(heading?.textContent).toContain('One key that never leaves.');
    expect(screen.getAllByText('Open the workspace').length).toBeGreaterThan(0);
  });

  it('renders the workspace shell at the workspace route', () => {
    window.history.replaceState({}, '', '/app');

    render(
      <ChymeThemeProvider>
        <App />
      </ChymeThemeProvider>,
    );

    expect(screen.getByText('Your keys. One interface.')).toBeDefined();
    expect(screen.getAllByText('Chyme API').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Chyme Vault').length).toBeGreaterThan(0);
  });
});
