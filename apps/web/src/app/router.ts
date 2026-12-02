/**
 * Routing.
 *
 * Chyme has a landing page and a signed-in workspace, and the workspace has
 * its own pages behind one shell. The number of places is small enough that
 * a router library would be more machinery than the job needs, so the
 * routes live here, on top of the browser's own history.
 *
 * The rules are the ones the browser already follows: a link to another
 * route is a normal link, the back button works, and a reload lands on the
 * same page.
 */

import { useCallback, useEffect, useState } from 'react';

/** The pages of the application, as paths. */
export type AppRoute =
  | '/'
  | '/app'
  | '/app/chat'
  | '/app/vault'
  | '/app/models'
  | '/app/insights'
  | '/app/tools'
  | '/app/keys';

/**
 * normalizePath resolves an arbitrary pathname onto a route.
 *
 * Unknown paths fall back to the landing page, or to the workspace overview
 * when they sit under /app — a stale bookmark lands somewhere useful rather
 * than on an error.
 */
export function routeForPathname(pathname: string): AppRoute {
  const path = pathname.replace(/\/+$/, '');
  if (path === '' || path === '/') {
    return '/';
  }
  if (path === '/app') {
    return '/app';
  }
  const known = [
    '/app/chat',
    '/app/vault',
    '/app/models',
    '/app/insights',
    '/app/tools',
    '/app/keys',
  ] as const;
  for (const route of known) {
    if (path === route) {
      return route;
    }
  }
  return path.startsWith('/app/') ? '/app' : '/';
}

/**
 * isAppRoute reports whether a path belongs to the workspace.
 */
export function isAppRoute(route: AppRoute): boolean {
  return route === '/app' || route.startsWith('/app/');
}

/**
 * useRoute returns the current route and a function to change it.
 */
export function useRoute(): [AppRoute, (path: AppRoute) => void] {
  const [route, setRoute] = useState<AppRoute>(() =>
    routeForPathname(typeof window === 'undefined' ? '/' : window.location.pathname),
  );

  useEffect(() => {
    const handlePopState = () => {
      setRoute(routeForPathname(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const navigate = useCallback((path: AppRoute) => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setRoute(path);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  return [route, navigate];
}
