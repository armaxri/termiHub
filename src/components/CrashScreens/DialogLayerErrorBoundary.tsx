import { X } from "lucide-react";
import type { ReactNode } from "react";
import { openDiagnosticsExport } from "@/components/Diagnostics/diagnosticsDialogStore";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import { CrashFallback, ErrorBoundary, Modal } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { LOG_VIEWER_NOTE } from "./RegionErrorBoundary";

/**
 * Error boundary around the app's dialog layer — prompts, editors, pickers and
 * confirmations (#7018). A dialog that throws while rendering shows the shared
 * crash screen in a dialog of its own; the panels and the sidebar behind it
 * stay mounted. Close re-mounts the layer; Report a problem and Export
 * diagnostics open on top of the crash dialog, so they must be mounted outside
 * this boundary.
 */
export function DialogLayerErrorBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary
      label="dialogs"
      fallback={(error, reset, info) => (
        <Modal
          open
          onOpenChange={(open) => {
            if (!open) reset();
          }}
          size="lg"
          title="A dialog crashed"
          data-testid="dialog-crash-modal"
        >
          <CrashFallback
            size="dialog"
            title="A dialog crashed"
            hint="Your sessions and panels are still running. Close this to go back to them."
            keepsFailingHint="This keeps failing: report it, then avoid the action that opens the dialog."
            note={LOG_VIEWER_NOTE}
            error={error}
            componentStack={info.componentStack}
            failedRetries={info.failedRetries}
            action={{ label: "Close", icon: <X size={ICON_SIZE.xs} />, onClick: reset }}
            onReport={openReportProblem}
            onExportDiagnostics={openDiagnosticsExport}
            data-testid="dialog-crash"
          />
        </Modal>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
