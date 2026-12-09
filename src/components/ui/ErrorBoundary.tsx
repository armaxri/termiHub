import { RotateCcw } from "lucide-react";
import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { frontendError } from "@/utils/frontendLog";
import { CrashFallback } from "./CrashFallback";
import { ICON_SIZE } from "./iconSize";

/** What a boundary knows about a crash beyond the error itself (#7018). */
export interface ErrorBoundaryCrashInfo {
  /** React's component stack for the throw, once `componentDidCatch` ran. */
  componentStack: string | null;
  /** Retries in a row (`reset` calls) whose re-render crashed again. */
  failedRetries: number;
}

export interface ErrorBoundaryProps {
  children: ReactNode;
  /**
   * Custom fallback UI. Receives the caught error, a `reset` callback that
   * clears the boundary so its subtree re-mounts and re-renders (a localized
   * retry), and the crash's component stack and failed-retry count. When
   * omitted, a full-height crash screen with a window reload is shown.
   */
  fallback?: (error: Error, reset: () => void, info: ErrorBoundaryCrashInfo) => ReactNode;
  /**
   * Human-readable context (e.g. a panel id) prepended to the logged error so a
   * crash can be traced to the boundary that caught it.
   */
  label?: string;
}

interface ErrorBoundaryState extends ErrorBoundaryCrashInfo {
  error: Error | null;
  /** `reset` ran and its re-render has not committed yet. */
  retrying: boolean;
}

/**
 * Catches unhandled React rendering errors in its subtree and renders a
 * fallback instead of letting the throw propagate to an ancestor boundary
 * (which would tear the whole tree down).
 *
 * Place a boundary around each independently-recoverable region — e.g. each
 * split-view panel — so one region's render crash is isolated from its
 * siblings. Provide a {@link ErrorBoundaryProps.fallback} that calls its
 * `reset` argument for a localized retry; the default fallback reloads the
 * window and is meant for the app-wide root boundary only.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    error: null,
    componentStack: null,
    failedRetries: 0,
    retrying: false,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const scope = this.props.label ? ` (${this.props.label})` : "";
    // Route the caught render crash into the user-openable LogViewer (never the
    // DevTools console, which users cannot reach). The component stack pinpoints
    // the failing subtree (OBS-005).
    const stack = error.stack ? `\n${error.stack}` : "";
    const componentStack = info.componentStack ? `\n${info.componentStack}` : "";
    frontendError("react", `render error${scope}: ${error.message}${stack}${componentStack}`);
    this.setState((s) => ({
      componentStack: info.componentStack ?? null,
      failedRetries: s.retrying ? s.failedRetries + 1 : 0,
      retrying: false,
    }));
  }

  componentDidUpdate(): void {
    // A retry whose re-render committed without a throw recovered the subtree.
    if (this.state.retrying && !this.state.error) {
      this.setState({ retrying: false, failedRetries: 0 });
    }
  }

  /** Clear the caught error so the subtree is attempted again. */
  reset = (): void => {
    this.setState({ error: null, componentStack: null, retrying: true });
  };

  render(): ReactNode {
    const { error, componentStack, failedRetries } = this.state;
    if (error) {
      if (this.props.fallback) {
        return this.props.fallback(error, this.reset, { componentStack, failedRetries });
      }
      return <DefaultErrorFallback error={error} componentStack={componentStack} />;
    }
    return this.props.children;
  }
}

/**
 * Full-height crash screen for a boundary without its own fallback: a window
 * reload and Copy error details. The app's root boundary passes a richer
 * fallback (Report a problem, Export diagnostics) from `CrashScreens`.
 */
function DefaultErrorFallback({
  error,
  componentStack,
}: {
  error: Error;
  componentStack: string | null;
}): ReactNode {
  return (
    <CrashFallback
      size="page"
      title="termiHub crashed"
      hint="The window has to reload to recover."
      error={error}
      componentStack={componentStack}
      action={{
        label: "Reload window",
        icon: <RotateCcw size={ICON_SIZE.xs} />,
        onClick: () => window.location.reload(),
      }}
    />
  );
}
