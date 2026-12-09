import { Copy, ExternalLink, FileArchive } from "lucide-react";
import { openDiagnosticsExport } from "@/components/Diagnostics/diagnosticsDialogStore";
import { Button, Modal } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppInfo } from "@/hooks/useAppInfo";
import { copyBuildInfo, openHelpUrl } from "@/services/helpActions";
import { reportEnvironmentLines, reportIssueUrl } from "@/services/helpLinks";
import { MASKED_IDENTIFIERS_NOTE } from "@/utils/exportRedaction";
import { getPlatform } from "@/utils/platform";
import { useReportProblemStore } from "./reportProblemStore";
import "./ReportProblem.css";

/**
 * Help → "Report a problem…" (#6900), wired to its store. The app mounts this
 * one; see {@link ReportProblemModal} for what it shows.
 */
export function ReportProblemDialog() {
  const open = useReportProblemStore((s) => s.open);
  const setOpen = useReportProblemStore((s) => s.setOpen);

  const handleExportDiagnostics = () => {
    setOpen(false);
    openDiagnosticsExport();
  };

  return (
    <ReportProblemModal
      open={open}
      onOpenChange={setOpen}
      onExportDiagnostics={handleExportDiagnostics}
    />
  );
}

/** Props for {@link ReportProblemModal}. */
export interface ReportProblemModalProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Open or close the dialog. */
  onOpenChange: (open: boolean) => void;
  /** Export diagnostics, from the dialog's footer. */
  onExportDiagnostics: () => void | Promise<void>;
}

/**
 * The Report a problem dialog without any store (#7018), so the root crash
 * screen can show it after the app's tree is gone. Shows exactly what a report
 * prefills (the build and the OS) before anything leaves the dialog, then
 * offers three ways on: copy the build info, export diagnostics, or open the
 * tracker's issue form in the browser with those lines filled in. termiHub
 * sends nothing itself, and never attaches logs.
 */
export function ReportProblemModal({
  open,
  onOpenChange,
  onExportDiagnostics,
}: ReportProblemModalProps) {
  const appInfo = useAppInfo();
  const platform = getPlatform();
  const lines = reportEnvironmentLines(appInfo, platform);

  const handleOpenIssue = async () => {
    await openHelpUrl(reportIssueUrl(appInfo, platform));
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Report a problem"
      description="See what a problem report includes, then open the issue form"
      data-testid="report-problem-dialog"
      footer={
        <>
          <Button
            variant="secondary"
            icon={<FileArchive size={ICON_SIZE.xs} />}
            onClick={onExportDiagnostics}
            data-testid="report-problem-export-diagnostics"
          >
            Export diagnostics…
          </Button>
          <Button
            variant="secondary"
            icon={<Copy size={ICON_SIZE.xs} />}
            onClick={appInfo ? () => copyBuildInfo(appInfo) : undefined}
            errorToast={false}
            disabled={!appInfo}
            data-testid="report-problem-copy-build-info"
          >
            Copy build info
          </Button>
          <Button
            variant="primary"
            icon={<ExternalLink size={ICON_SIZE.xs} />}
            onClick={handleOpenIssue}
            data-testid="report-problem-open-issue"
          >
            Open issue form
          </Button>
        </>
      }
    >
      <p className="report-problem__note">
        termiHub sends nothing. “Open issue form” opens GitHub in your browser with these lines
        filled in, and you can change or remove them before you submit:
      </p>
      <pre className="report-problem__preview" data-testid="report-problem-preview">
        {lines.join("\n")}
      </pre>
      <p className="report-problem__note">
        No logs, host names or settings are included. To share logs, export diagnostics, check the
        file and attach it to the issue yourself. In exported diagnostics: {MASKED_IDENTIFIERS_NOTE}
      </p>
    </Modal>
  );
}
