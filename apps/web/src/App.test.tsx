import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

import App from './App';
import { ChymeThemeProvider } from './theme/ThemeRoot';

/**
 * A render smoke test: it catches a broken component contract or a missing
 * theme token without asserting on markup that is still moving.
 */
describe('App', () => {
  beforeEach(() => {
    // The smoke tests cover the unconfigured build; the configured build
    // mounts the Ace ID provider and is covered by the auth unit tests.
    vi.stubEnv('VITE_ACE_ID_CLIENT_ID', '');
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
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

  it('renders the workspace shell at the workspace route', async () => {
    window.history.replaceState({}, '', '/app');

    render(
      <ChymeThemeProvider>
        <App />
      </ChymeThemeProvider>,
    );

    expect((await screen.findAllByText('Overview')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('Chyme Vault')).length).toBeGreaterThan(0);
  });

  it('renders the tools and skills page at its route', async () => {
    window.history.replaceState({}, '', '/app/tools');

    render(
      <ChymeThemeProvider>
        <App />
      </ChymeThemeProvider>,
    );

    expect((await screen.findAllByText('Tools & skills')).length).toBeGreaterThan(0);
  });
});
