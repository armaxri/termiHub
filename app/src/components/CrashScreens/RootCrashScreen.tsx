import { RotateCcw } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { defaultDiagnosticsFileName } from "@/components/Diagnostics/DiagnosticsExportDialog";
import { ReportProblemModal } from "@/components/Help/ReportProblemDialog";
import { CrashFallback, InlineStatus, TooltipProvider } from "@/components/ui";
import type { ErrorBoundaryCrashInfo } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { SavedDiagnosticsExport } from "@/components/Help/reportProblemStore";
import { exportDiagnosticsBundle, localOpenFolder } from "@/services/api";
import { save } from "@/services/nativeDialog";
import { errorMessage } from "@/utils/errorMessage";
import { frontendError } from "@/utils/frontendLog";
import { parentDir } from "@/utils/paths";

/** What a window reload keeps, said on the root crash screen. */
export const ROOT_RELOAD_NOTE =
  "Reload window rebuilds the window: background sessions reattach, other terminals start " +
  "a new session. The error is kept in the log, which Export diagnostics includes.";

type ExportStatus = { kind: "success" | "error"; message: string } | null;

/** Props for {@link RootCrashScreen}. */
export interface RootCrashScreenProps {
  /** The error that reached the app's root boundary. */
  error: Error;
  /** The crash's component stack and retry count. */
  info: ErrorBoundaryCrashInfo;
}

/**
 * The crash screen of the app's root boundary (#7018). By the time it shows,
 * the whole app tree — the app store, the toast host and every dialog — is
 * gone, so it uses none of them: Report a problem opens the store-free
 * {@link ReportProblemModal}, and Export diagnostics saves this computer's
 * bundle directly (remote agents are not included) and shows the result in
 * place. Exported from the report, it comes back to the report, which names
 * the zip and offers Show in folder (#7020).
 */
export function RootCrashScreen({ error, info }: RootCrashScreenProps) {
  const [reportOpen, setReportOpen] = useState(false);
  const [exportStatus, setExportStatus] = useState<ExportStatus>(null);
  const [savedExport, setSavedExport] = useState<SavedDiagnosticsExport | null>(null);

  const runExport = async (fromReport: boolean) => {
    setReportOpen(false);
    setExportStatus(null);
    try {
      const destination = await save({
        defaultPath: defaultDiagnosticsFileName(),
        filters: [{ name: "Zip archive", extensions: ["zip"] }],
      });
      if (destination) {
        const result = await exportDiagnosticsBundle(destination);
        if (fromReport) {
          setSavedExport({ path: result.path, fileCount: result.fileCount });
        } else {
          setExportStatus({
            kind: "success",
            message: `Diagnostics saved (${result.fileCount} files): ${result.path}`,
          });
        }
      }
    } catch (err) {
      frontendError(
        "crash",
        `export diagnostics from the crash screen failed: ${errorMessage(err)}`
      );
      setExportStatus({ kind: "error", message: `Export failed: ${errorMessage(err)}` });
      return;
    }
    if (fromReport) setReportOpen(true);
  };

  const handleReveal = (path: string) => {
    localOpenFolder(parentDir(path)).catch((err: unknown) => {
      setReportOpen(false);
      setExportStatus({
        kind: "error",
        message: `Couldn't open the folder: ${errorMessage(err)}`,
      });
    });
  };

  return (
    <TooltipProvider>
      <CrashFallback
        size="page"
        title="termiHub's window crashed"
        hint="Sessions in this window ended. Background sessions keep running."
        note={ROOT_RELOAD_NOTE}
        error={error}
        componentStack={info.componentStack}
        failedRetries={info.failedRetries}
        action={{
          label: "Reload window",
          icon: <RotateCcw size={ICON_SIZE.xs} />,
          onClick: () => window.location.reload(),
        }}
        onReport={() => setReportOpen(true)}
        onExportDiagnostics={() => runExport(false)}
        data-testid="root-crash"
      >
        <InlineStatus
          kind={exportStatus?.kind ?? "info"}
          message={exportStatus?.message ?? null}
          testId="root-crash-export-status"
        />
      </CrashFallback>
      <ReportProblemModal
        open={reportOpen}
        onOpenChange={setReportOpen}
        onExportDiagnostics={() => runExport(true)}
        savedExport={savedExport}
        onRevealExport={handleReveal}
      />
    </TooltipProvider>
  );
}

/** `fallback` for the app's root {@link ErrorBoundary}. */
export function renderRootCrash(
  error: Error,
  _reset: () => void,
  info: ErrorBoundaryCrashInfo
): ReactNode {
  return <RootCrashScreen error={error} info={info} />;
}
