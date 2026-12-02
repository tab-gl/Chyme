/**
 * The error boundary.
 *
 * Anything the application throws while rendering lands here instead of
 * leaving a white page. The fallback says what happened in plain words,
 * offers a reload, and remembers nothing — it is the last line of the UI,
 * so it deliberately avoids depending on anything that might be the thing
 * that broke.
 */

import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  failure: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override readonly state: ErrorBoundaryState = { failure: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { failure: error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // The console is the only channel available inside a boundary; keep the
    // stack, it is the one priceless artefact of the crash.
    console.error('chyme: the interface crashed', error, info.componentStack);
  }

  private readonly reload = () => {
    window.location.reload();
  };

  private readonly backToLanding = () => {
    window.location.assign('/');
  };

  override render(): ReactNode {
    const { failure } = this.state;
    if (failure === null) {
      return this.props.children;
    }

    return (
      <main
        role="alert"
        className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-[var(--color-background-body,#faf7f4)] px-6 text-center"
      >
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--color-text-disabled,#8a817b)]">
          Something broke
        </p>
        <h1 className="max-w-md text-balance text-2xl font-bold tracking-tight text-[var(--color-text-primary,#1f1712)] sm:text-3xl">
          Chyme hit an unexpected error.
        </h1>
        <p className="max-w-md text-pretty text-sm leading-relaxed text-[var(--color-text-secondary,#5c544d)]">
          {failure.message || 'An error with no message was thrown.'} The error was logged; the
          service itself is not affected.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={this.reload}
            className="rounded-full bg-[var(--color-accent,#f86800)] px-5 py-2.5 text-sm font-semibold text-[var(--color-on-accent,#241103)] transition-opacity duration-200 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent,#f86800)]"
          >
            Reload Chyme
          </button>
          <button
            type="button"
            onClick={this.backToLanding}
            className="rounded-full border border-[var(--color-border-emphasized,#d8d1ca)] px-5 py-2.5 text-sm font-semibold text-[var(--color-text-primary,#1f1712)] transition-opacity duration-200 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent,#f86800)]"
          >
            Back to the landing page
          </button>
        </div>
      </main>
    );
  }
}
