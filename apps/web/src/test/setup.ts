/**
 * The test environment.
 *
 * jsdom does not implement the browser APIs the animation layer leans on —
 * `matchMedia` and `IntersectionObserver` among them. The stubs here are
 * the smallest ones that let a component mount and be asserted on, without
 * pretending to animate anything.
 */

import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

if (typeof window !== 'undefined') {
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  }

  if (typeof window.IntersectionObserver === 'undefined') {
    class StubIntersectionObserver implements IntersectionObserver {
      readonly root: Element | Document | null = null;
      readonly rootMargin: string = '0px';
      readonly scrollMargin: string = '0px';
      readonly thresholds: ReadonlyArray<number> = [0];

      constructor(_callback: IntersectionObserverCallback) {
        // The stub never reports an intersection, so an element that waits
        // for one simply stays where it is.
      }

      observe(): void {
        // Nothing to observe in a stub.
      }

      unobserve(): void {
        // Nothing to observe in a stub.
      }

      disconnect(): void {
        // Nothing to observe in a stub.
      }

      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }

    Object.defineProperty(window, 'IntersectionObserver', {
      writable: true,
      configurable: true,
      value: StubIntersectionObserver,
    });
  }

  if (typeof window.ResizeObserver === 'undefined') {
    class StubResizeObserver implements ResizeObserver {
      constructor(_callback: ResizeObserverCallback) {
        // The stub never reports a size, which is enough for a component
        // that only asks for the viewport once.
      }

      observe(): void {
        // Nothing to observe in a stub.
      }

      unobserve(): void {
        // Nothing to observe in a stub.
      }

      disconnect(): void {
        // Nothing to observe in a stub.
      }
    }

    Object.defineProperty(window, 'ResizeObserver', {
      writable: true,
      configurable: true,
      value: StubResizeObserver,
    });
  }

  if (typeof window.requestAnimationFrame !== 'function') {
    Object.defineProperty(window, 'requestAnimationFrame', {
      writable: true,
      configurable: true,
      value: (callback: FrameRequestCallback) =>
        setTimeout(() => callback(Date.now()), 16) as unknown as number,
    });
    Object.defineProperty(window, 'cancelAnimationFrame', {
      writable: true,
      configurable: true,
      value: (handle: number) => clearTimeout(handle as unknown as NodeJS.Timeout),
    });
  }
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
