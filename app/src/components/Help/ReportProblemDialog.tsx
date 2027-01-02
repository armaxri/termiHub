import { FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { openDiagnosticsExport } from "@/components/Diagnostics/diagnosticsDialogStore";
import { revealDownload, revealDownloadLabel } from "@/components/TransferQueue/revealDownload";
import { Button, Modal } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppInfo } from "@/hooks/useAppInfo";
import { openHelpUrl } from "@/services/helpActions";
import { bugReportUrl, reportIssueEnvironment } from "@/services/helpLinks";
import { crashReportText, type ReportedCrash } from "@/utils/crashDetails";
import { MASKED_IDENTIFIERS_NOTE, redactForExport } from "@/utils/exportRedaction";
import { getBasename } from "@/utils/paths";
import { getPlatform } from "@/utils/platform";
import { BuildInfoBlock } from "./BuildInfoBlock";
import { useReportProblemStore, type SavedDiagnosticsExport } from "./reportProblemStore";
import "./ReportProblem.css";

/**
 * Help → "Report a problem…" (#6900), wired to its store. The app mounts this
 * one; see {@link ReportProblemModal} for what it shows. Export diagnostics
 * runs from inside the report and comes back to it (#7020): the dialog then
 * names the saved zip and offers Show in folder.
 */
export function ReportProblemDialog() {
  const open = useReportProblemStore((s) => s.open);
  const setOpen = useReportProblemStore((s) => s.setOpen);
  const savedExport = useReportProblemStore((s) => s.savedExport);
  const setSavedExport = useReportProblemStore((s) => s.setSavedExport);
  const crash = useReportProblemStore((s) => s.crash);

  const handleExportDiagnostics = () => {
    setOpen(false);
    openDiagnosticsExport((result) => {
      if (result) setSavedExport({ path: result.path, fileCount: result.fileCount });
      setOpen(true);
    });
  };

  return (
    <ReportProblemModal
      open={open}
      onOpenChange={setOpen}
      onExportDiagnostics={handleExportDiagnostics}
      savedExport={savedExport}
      onRevealExport={revealDownload}
      crash={crash}
    />
  );
}

/** Props for {@link ReportProblemModal}. */
export interface ReportProblemModalProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Open or close the dialog. */
  onOpenChange: (open: boolean) => void;
  /** Export diagnostics, from the dialog's Attach step. */
  onExportDiagnostics: () => void | Promise<void>;
  /** The zip saved during this report, named in the Attach step (#7020). */
  savedExport?: SavedDiagnosticsExport | null;
  /** Show the saved zip in the OS file manager. */
  onRevealExport?: (path: string) => void;
  /**
   * The crash a crash screen (#9372) or the crash report viewer (#10197)
   * opened the report for. The report then includes its redacted error or
   * report summary: shown in step 1 and prefilled as what happened.
   */
  crash?: ReportedCrash | null;
}

/** The redacted crash text as step 1 shows it, for the crash it was made for. */
type CrashPreview = { crash: ReportedCrash; text: string | null };

/**
 * The Report a problem dialog without any store (#7018), so the root crash
 * screen can show it after the app's tree is gone. It is the hub of a report
 * (#7020), in three steps:
 *
 * 1. Describe: the build-info block the issue form is prefilled with, shown
 *    before anything leaves the dialog, with its one Copy; from a crash
 *    screen also the crash's redacted error (#9372), from the crash report
 *    viewer a redacted summary of the report (#10197).
 * 2. Attach (optional): export diagnostics and come back; the saved zip is
 *    named here with Show in folder.
 * 3. Open the tracker's issue form in the browser.
 *
 * termiHub sends nothing itself and never attaches logs. The prefilled
 * Environment field of the bug report form (#7214) goes through the shared export redaction (#7017) like every other way out.
 */
export function ReportProblemModal({
  open,
  onOpenChange,
  onExportDiagnostics,
  savedExport = null,
  onRevealExport,
  crash = null,
}: ReportProblemModalProps) {
  const appInfo = useAppInfo();
  const platform = getPlatform();
  const [crashPreview, setCrashPreview] = useState<CrashPreview | null>(null);

  // Step 1 shows the crash exactly as the issue form gets it: redacted.
  useEffect(() => {
    if (!crash) return;
    let cancelled = false;
    crashReportText(crash)
      .then((text) => {
        if (!cancelled) setCrashPreview({ crash, text });
      })
      .catch(() => {
        if (!cancelled) setCrashPreview({ crash, text: null });
      });
    return () => {
      cancelled = true;
    };
  }, [crash]);
  const shownCrash = crash && crashPreview?.crash === crash ? crashPreview : null;

  const handleOpenIssue = async () => {
    const environment = await redactForExport(reportIssueEnvironment(appInfo, platform));
    const whatHappened = crash ? await crashReportText(crash) : undefined;
    await openHelpUrl(bugReportUrl(environment, whatHappened));
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Report a problem"
      description="Check what the report includes, attach diagnostics if you like, then open the issue form"
      data-testid="report-problem-dialog"
      footer={
        <>
          <Button
            variant="secondary"
            onClick={() => onOpenChange(false)}
            data-testid="report-problem-close"
          >
            Close
          </Button>
          <Button
            variant="primary"
            icon={<MEANING_ICONS.reportProblem size={ICON_SIZE.xs} />}
            onClick={handleOpenIssue}
            opensExternal
            data-testid="report-problem-open-issue"
          >
            Open issue form
          </Button>
        </>
      }
    >
      <p className="report-problem__note">
        termiHub sends nothing. “Open issue form” opens GitHub in your browser with these lines
        filled in, and you can change or remove them before you submit.
      </p>

      <section className="report-problem__step" aria-labelledby="report-problem-step-describe">
        <h3 className="report-problem__step-title" id="report-problem-step-describe">
          1. What the report includes
        </h3>
        <BuildInfoBlock
          data-testid="report-problem-preview"
          copyTestId="report-problem-copy-build-info"
        />
        {crash && (
          <div className="report-problem__crash" data-testid="report-problem-crash">
            <p className="report-problem__note">
              The error, as “What happened?” in the form. {MASKED_IDENTIFIERS_NOTE}
            </p>
            <pre className="ui-crash__stack" data-testid="report-problem-crash-text">
              {shownCrash ? (shownCrash.text ?? "The error could not be redacted.") : "Loading…"}
            </pre>
          </div>
        )}
      </section>

      <section className="report-problem__step" aria-labelledby="report-problem-step-attach">
        <h3 className="report-problem__step-title" id="report-problem-step-attach">
          2. Attach diagnostics (optional)
        </h3>
        <p className="report-problem__note">
          No logs, host names or settings are in the report. To share logs, export diagnostics: you
          can check every file before you save it, then attach the zip to the issue yourself.{" "}
          {MASKED_IDENTIFIERS_NOTE}
        </p>
        {savedExport ? (
          <div className="report-problem__saved" data-testid="report-problem-saved-export">
            <span className="report-problem__saved-text">
              Saved <code className="report-problem__file">{getBasename(savedExport.path)}</code> (
              {savedExport.fileCount} files)
            </span>
            {onRevealExport && (
              <Button
                variant="link"
                size="sm"
                icon={<FolderOpen size={ICON_SIZE.xs} />}
                onClick={() => onRevealExport(savedExport.path)}
                data-testid="report-problem-reveal-export"
              >
                {revealDownloadLabel()}
              </Button>
            )}
          </div>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          icon={<MEANING_ICONS.exportDiagnostics size={ICON_SIZE.xs} />}
          onClick={onExportDiagnostics}
          data-testid="report-problem-export-diagnostics"
        >
          {savedExport ? "Export again…" : "Export diagnostics…"}
        </Button>
      </section>

      <section className="report-problem__step" aria-labelledby="report-problem-step-open">
        <h3 className="report-problem__step-title" id="report-problem-step-open">
          3. Open the issue form
        </h3>
        <p className="report-problem__note">
          Describe what happened in the form, then attach the diagnostics zip if you saved one.
        </p>
      </section>
    </Modal>
  );
}
