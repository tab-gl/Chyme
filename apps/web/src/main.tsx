import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './index.css';
import App from './App';
import { AuthGate } from './auth/AuthGate';
import { ChymeThemeProvider } from './theme/ThemeRoot';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Chyme could not start: the #root element is missing.');
}

createRoot(container).render(
  <StrictMode>
    <ChymeThemeProvider>
      <AuthGate>
        <App />
      </AuthGate>
    </ChymeThemeProvider>
  </StrictMode>,
);
