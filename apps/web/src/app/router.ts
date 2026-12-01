/**
 * Routing.
 *
 * Chyme has two places: the landing page and the workspace. That is a small
 * enough number of routes that a router library would be more machinery
 * than the job needs, so the routes are handled here, on top of the
 * browser's own history.
 *
 * The rules are the ones the browser already follows: a link to another
 * route is a normal link, the back button works, and a reload lands on the
 * same page.
 */

import { useCallback, useEffect, useState } from 'react';

/**
 * Route describes a place in the application.
 */
type Route = 'landing' | 'workspace';

/**
 * routeForPathname maps a path onto a route.
 */
export function routeForPathname(pathname: string): Route {
  const path = pathname.replace(/\/+$/, '');
  if (path === '' || path === '/') {
    return 'landing';
  }
  return 'workspace';
}

/**
 * useRoute returns the current route and a function to change it.
 */
export function useRoute(): [Route, (path: string) => void] {
  const [route, setRoute] = useState<Route>(() =>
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

  const navigate = useCallback((path: string) => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setRoute(routeForPathname(path));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  return [route, navigate];
}
