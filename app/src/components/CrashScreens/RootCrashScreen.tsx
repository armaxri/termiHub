import { ListX, RotateCcw } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { DiagnosticsExportModal } from "@/components/Diagnostics/DiagnosticsExportDialog";
import { ReportProblemModal } from "@/components/Help/ReportProblemDialog";
import { SavedExportRow } from "@/components/Help/SavedExportRow";
import { CrashFallback, InlineStatus, KEEPS_FAILING_AFTER, TooltipProvider } from "@/components/ui";
import type { ErrorBoundaryCrashInfo } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { SavedDiagnosticsExport } from "@/components/Help/reportProblemStore";
import { localOpenFolder } from "@/services/api";
import type { DiagnosticsExportResult } from "@/types/diagnostics";
import type { CrashDetails } from "@/utils/crashDetails";
import { errorMessage } from "@/utils/errorMessage";
import { parentDir } from "@/utils/paths";
import { reloadAfterRootCrash, rootCrashesInARow } from "@/utils/rootCrashReload";

/** What a window reload keeps, said on the root crash screen. */
export const ROOT_RELOAD_NOTE =
  "Reload window rebuilds the window: background sessions reattach, other terminals start " +
  "a new session. The error is kept in the log, which Export diagnostics includes.";

/**
 * The hint once the window crashed {@link KEEPS_FAILING_AFTER} times in a row
 * (#9371), naming the way out of the loop.
 */
export const ROOT_KEEPS_FAILING_HINT =
  "This keeps failing: report it, then reload without reopening tabs.";

/** What "Reload without reopening tabs" keeps, said once it is offered. */
export const ROOT_SKIP_RESTORE_NOTE =
  "Reload without reopening tabs opens the window with no tabs. Your saved tabs stay on " +
  "disk until you open a new tab.";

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
 * {@link ReportProblemModal} with the crash's redacted error (#9372), and Export
 * diagnostics opens the store-free {@link DiagnosticsExportModal}, the same
 * file review as everywhere else (#9372), for this computer's bundle (remote
 * agents are not included). The saved zip is named in place with Show in
 * folder, the same {@link SavedExportRow} as Report a problem (#10270);
 * exported from the report, it comes back to the report, which shows it
 * there (#7020).
 */
export function RootCrashScreen({ error, info }: RootCrashScreenProps) {
  const [reportOpen, setReportOpen] = useState(false);
  // Why Show in folder failed; the saved zip stays named above it.
  const [revealError, setRevealError] = useState<string | null>(null);
  // The zip saved from the report, named there, and the one saved from the screen.
  const [savedExport, setSavedExport] = useState<SavedDiagnosticsExport | null>(null);
  const [screenExport, setScreenExport] = useState<SavedDiagnosticsExport | null>(null);
  // #9371: crashes in a row across reloads; a reload resets the boundary's own count.
  const [crashes] = useState(rootCrashesInARow);
  const keepsFailing = crashes >= KEEPS_FAILING_AFTER;

  // Where the export was opened from: the crash screen, the report, or neither.
  const [exportFrom, setExportFrom] = useState<"screen" | "report" | null>(null);
  const [crash, setCrash] = useState<CrashDetails | null>(null);

  const openExport = (from: "screen" | "report") => {
    setReportOpen(false);
    setRevealError(null);
    setExportFrom(from);
  };

  /** Close the export; one opened from the report returns to it. */
  const closeExport = () => {
    if (exportFrom === "report") setReportOpen(true);
    setExportFrom(null);
  };

  const handleSaved = (result: DiagnosticsExportResult) => {
    const saved = { path: result.path, fileCount: result.fileCount };
    if (exportFrom === "report") setSavedExport(saved);
    else setScreenExport(saved);
    closeExport();
  };

  const handleReveal = (path: string) => {
    setRevealError(null);
    localOpenFolder(parentDir(path)).catch((err: unknown) => {
      setReportOpen(false);
      setRevealError(`Couldn't open the folder: ${errorMessage(err)}`);
    });
  };

  return (
    <TooltipProvider>
      <CrashFallback
        size="page"
        title="termiHub's window crashed"
        hint="Sessions in this window ended. Background sessions keep running."
        keepsFailingHint={ROOT_KEEPS_FAILING_HINT}
        note={keepsFailing ? `${ROOT_RELOAD_NOTE} ${ROOT_SKIP_RESTORE_NOTE}` : ROOT_RELOAD_NOTE}
        error={error}
        componentStack={info.componentStack}
        // At the root a load that crashed counts as a failed try: the window
        // has no retry button, only Reload window.
        failedRetries={Math.max(crashes, info.failedRetries)}
        action={{
          label: "Reload window",
          icon: <RotateCcw size={ICON_SIZE.xs} />,
          onClick: () => reloadAfterRootCrash(crashes, false),
        }}
        keepsFailingAction={{
          label: "Reload without reopening tabs",
          icon: <ListX size={ICON_SIZE.xs} />,
          onClick: () => reloadAfterRootCrash(crashes, true),
        }}
        onReport={(details) => {
          setCrash(details);
          setReportOpen(true);
        }}
        onExportDiagnostics={() => openExport("screen")}
        data-testid="root-crash"
      >
        {screenExport && (
          <SavedExportRow
            path={screenExport.path}
            fileCount={screenExport.fileCount}
            onReveal={handleReveal}
            testId="root-crash-saved-export"
            revealTestId="root-crash-reveal-export"
          />
        )}
        <InlineStatus kind="error" message={revealError} testId="root-crash-export-status" />
      </CrashFallback>
      <ReportProblemModal
        open={reportOpen}
        onOpenChange={setReportOpen}
        onExportDiagnostics={() => openExport("report")}
        savedExport={savedExport}
        onRevealExport={handleReveal}
        crash={crash}
      />
      <DiagnosticsExportModal
        open={exportFrom !== null}
        onOpenChange={(open) => {
          if (!open) closeExport();
        }}
        onSaved={handleSaved}
        remoteAgents={null}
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
