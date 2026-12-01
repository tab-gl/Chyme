/**
 * Chyme — the application.
 *
 * Two places live here. The landing page is what a reader sees first; the
 * workspace is what they see once they sign in. The route is decided from
 * the path, and both halves are always available — nothing here needs a
 * session to render.
 */

import { useRoute } from './app/router';
import { LandingPage } from './landing/LandingPage';
import { WorkspaceShell } from './workspace/WorkspaceShell';

/**
 * App routes between the landing page and the workspace.
 */
export default function App() {
  const [route, navigate] = useRoute();

  if (route === 'workspace') {
    return <WorkspaceShell />;
  }

  return <LandingPage onOpenWorkspace={() => navigate('/app')} />;
}
