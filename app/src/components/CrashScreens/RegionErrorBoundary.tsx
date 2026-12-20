import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { ReactNode } from "react";
import { openDiagnosticsExport } from "@/components/Diagnostics/diagnosticsDialogStore";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import { CrashFallback, ErrorBoundary } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** Where a crash's error lands, said on every in-app crash screen (#7018). */
export const LOG_VIEWER_NOTE = "The error is also in the Log Viewer.";

/** Props for {@link RegionErrorBoundary}. */
export interface RegionErrorBoundaryProps {
  children: ReactNode;
  /** What crashed, in plain words: "The Connections sidebar crashed". */
  title: string;
  /** One sentence on what still works. */
  hint: string;
  /** The hint once Retry keeps failing, naming the next step. */
  keepsFailingHint: string;
  /** Context for the logged error. */
  label: string;
  /** Test hook for the fallback. */
  testId: string;
}

/**
 * Error boundary for one region of the window — the sidebar, an overlay view
 * (#7018). A render throw there shows the shared crash screen in that region
 * only, so it no longer reaches the root boundary and unmounts every terminal
 * panel. Retry re-mounts the region; Report a problem and Export diagnostics
 * open the app's dialogs, which live outside every region.
 */
export function RegionErrorBoundary({
  children,
  title,
  hint,
  keepsFailingHint,
  label,
  testId,
}: RegionErrorBoundaryProps) {
  return (
    <ErrorBoundary
      label={label}
      fallback={(error, reset, info) => (
        <CrashFallback
          title={title}
          hint={hint}
          keepsFailingHint={keepsFailingHint}
          note={LOG_VIEWER_NOTE}
          error={error}
          componentStack={info.componentStack}
          failedRetries={info.failedRetries}
          action={{
            label: "Retry",
            icon: <MEANING_ICONS.retry size={ICON_SIZE.xs} />,
            onClick: reset,
          }}
          onReport={openReportProblem}
          onExportDiagnostics={openDiagnosticsExport}
          data-testid={testId}
        />
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
