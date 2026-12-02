/**
 * Chyme — the application.
 *
 * Two halves live here. The landing page is what a reader sees first; the
 * workspace is what they see once they sign in. The route is decided from
 * the path, and both halves are always available — nothing here needs a
 * session to render.
 */

import { lazy, Suspense } from 'react';

import { useRoute, isAppRoute } from './app/router';
import { LandingPage } from './landing/LandingPage';

// The workspace is one lazy chunk: a landing visitor never downloads it.
const WorkspaceShell = lazy(() =>
  import('./workspace/WorkspaceShell').then((module) => ({ default: module.WorkspaceShell })),
);

/**
 * App routes between the landing page and the workspace.
 */
function WorkspaceFallback() {
  return (
    <div
      role="status"
      aria-label="Loading the workspace"
      className="flex min-h-dvh items-center justify-center bg-[var(--color-background-body)]"
    >
      <span className="size-7 animate-spin rounded-full border-2 border-[var(--color-border-emphasized)] border-t-[var(--color-accent)]" />
    </div>
  );
}

export default function App() {
  const [route, navigate] = useRoute();

  if (isAppRoute(route)) {
    return (
      <Suspense fallback={<WorkspaceFallback />}>
        <WorkspaceShell route={route} onNavigate={navigate} onOpenLanding={() => navigate('/')} />
      </Suspense>
    );
  }

  return <LandingPage onOpenWorkspace={(path = '/app') => navigate(path)} />;
}
