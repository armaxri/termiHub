import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { ReactNode } from "react";
import { openDiagnosticsExport } from "@/components/Diagnostics/diagnosticsDialogStore";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import { LOG_VIEWER_NOTE } from "@/components/CrashScreens/RegionErrorBoundary";
import { CrashFallback, ErrorBoundary } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { quoteName } from "@/utils/joinWords";

interface PanelErrorBoundaryProps {
  children: ReactNode;
  /** Context for the logged error — the panel id whose subtree is guarded. */
  label?: string;
  /** Title of the tab the panel shows, so the crash screen can name it (#7018). */
  tabTitle?: string;
}

/** "The panel with “prod-db” crashed", or a plain "This panel crashed" without a tab. */
export function panelCrashTitle(tabTitle?: string): string {
  const name = tabTitle?.trim();
  return name ? `The panel with ${quoteName(name)} crashed` : "This panel crashed";
}

/**
 * Per-panel error boundary. Wrapping each split-view leaf (and the zoom
 * overlay) in its own boundary means a render throw in one panel shows a
 * localized fallback instead of propagating to the app-wide boundary, which
 * would unmount the whole tree and destroy every live session in the other
 * panels. The fallback (the shared crash screen, #7018) names the tab, offers
 * a localized retry that re-mounts only this panel's subtree, and Copy error
 * details, Report a problem and Export diagnostics.
 */
export function PanelErrorBoundary({ children, label, tabTitle }: PanelErrorBoundaryProps) {
  return (
    <ErrorBoundary
      label={label}
      fallback={(error, reset, info) => (
        <CrashFallback
          title={panelCrashTitle(tabTitle)}
          hint="Your other sessions are still running."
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
          data-testid="panel-error-boundary"
        />
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
