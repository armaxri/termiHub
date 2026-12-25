import { useEffect, useState } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Copy } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { crashReportBuild, crashReportLabel, crashReportMeta } from "@/utils/crashReportName";
import { Modal, Button, InlineStatus, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import { readAgentCrashReport, readCrashReport } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { redactForExport } from "@/utils/exportRedaction";
import { frontendLog } from "@/utils/frontendLog";
import { openDiagnosticsExport, useDiagnosticsDialogStore } from "./diagnosticsDialogStore";
import "./Diagnostics.css";

/**
 * Read-only view of one crash report: a local one (already redacted
 * on disk), or one on a connected remote agent (#3593), read over the existing
 * connection and redacted again on this computer. Shown as-is so the user sees
 * exactly what an export would contain. Copy puts it on the clipboard through
 * the shared export redaction (#7017), and Report a problem… goes on to the
 * report (#7020), so a crash report is not a dead end.
 *
 * The title names when the crash happened and a line above the text names the
 * build that crashed (#8573), both read from the report's header through
 * {@link crashReportMeta}, the same reading the Settings list uses.
 */
export function CrashReportViewer() {
  const name = useDiagnosticsDialogStore((s) => s.viewedReport);
  const agentReport = useDiagnosticsDialogStore((s) => s.viewedAgentReport);
  const setViewedReport = useDiagnosticsDialogStore((s) => s.setViewedReport);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const agentId = agentReport?.agentId ?? null;
  const agentReportName = agentReport?.name ?? null;

  useEffect(() => {
    setText(null);
    setError("");
    let read: Promise<string>;
    if (agentId && agentReportName) read = readAgentCrashReport(agentId, agentReportName);
    else if (name) read = readCrashReport(name);
    else return;
    let cancelled = false;
    read
      .then((t) => {
        if (!cancelled) setText(t);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(`Could not read the crash report: ${errorMessage(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [name, agentId, agentReportName]);

  const close = () => setViewedReport(null);

  const handleCopy = async () => {
    if (text === null) return;
    try {
      // Tauri clipboard plugin: navigator.clipboard rejects on macOS/WKWebView
      // when the window is not focused (#4327).
      await writeText(await redactForExport(text));
    } catch (err) {
      frontendLog("diagnostics", `Failed to copy the crash report: ${errorMessage(err)}`);
      toast.failure({ title: "Couldn't copy the crash report", reason: err });
      throw err;
    }
    // toast-policy: no-in-place-surface — the report is on the clipboard
    toast.success("Crash report copied to clipboard");
  };

  // #8573: the title names when the crash happened, and a line above the raw
  // text names the build that crashed, read from the report's own header.
  const reportName = agentReportName ?? name;
  const meta = reportName ? crashReportMeta(reportName, text) : null;
  const when = reportName && meta?.time ? crashReportLabel(reportName, meta) : null;
  const build = meta ? crashReportBuild(meta) : null;

  const handleReport = () => {
    close();
    openReportProblem();
  };

  return (
    <Modal
      open={name !== null || agentReport !== null}
      onOpenChange={(open) => !open && close()}
      size="lg"
      title={when ? `Crash report — ${when}` : "Crash report"}
      description={
        agentReport
          ? "A crash report from a connected agent, redacted again on this computer"
          : "The locally stored, redacted crash report"
      }
      data-testid="crash-report-viewer"
      footer={
        <>
          <Button variant="secondary" onClick={close} data-testid="crash-report-viewer-close">
            Close
          </Button>
          <Button
            variant="secondary"
            icon={<Copy size={ICON_SIZE.xs} />}
            onClick={handleCopy}
            errorToast={false}
            disabled={text === null}
            data-testid="crash-report-viewer-copy"
          >
            Copy
          </Button>
          <Button
            variant="secondary"
            icon={<MEANING_ICONS.exportDiagnostics size={ICON_SIZE.xs} />}
            onClick={() => {
              close();
              openDiagnosticsExport();
            }}
            data-testid="crash-report-viewer-export"
          >
            Export diagnostics…
          </Button>
          <Button
            variant="primary"
            icon={<MEANING_ICONS.reportProblem size={ICON_SIZE.xs} />}
            onClick={handleReport}
            data-testid="crash-report-viewer-report"
          >
            Report a problem…
          </Button>
        </>
      }
    >
      {error ? (
        <InlineStatus
          kind="error"
          role="alert"
          message={error}
          testId="crash-report-viewer-error"
        />
      ) : (
        <>
          {build && (
            <p className="diagnostics__report-build" data-testid="crash-report-viewer-build">
              {build}
            </p>
          )}
          <pre className="diagnostics__report" data-testid="crash-report-viewer-text">
            {text ?? "Loading…"}
          </pre>
        </>
      )}
    </Modal>
  );
}
