import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import App from './App';
import { ChymeThemeProvider } from './theme/ThemeRoot';

/**
 * A render smoke test: it catches a broken component contract or a missing
 * theme token without asserting on markup that is still moving.
 */
describe('App', () => {
  it('renders the shell and the backend status panel', () => {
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
