import { useEffect, useState } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Copy } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { crashReportBuild, crashReportLabel, crashReportMeta } from "@/utils/crashReportName";
import { Modal, Button, InlineStatus, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { openCrashReport, openReportProblem } from "@/components/Help/reportProblemStore";
import { readAgentCrashReport, readCrashReport } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { redactForExport } from "@/utils/exportRedaction";
import { frontendLog } from "@/utils/frontendLog";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { openDiagnosticsExport, useDiagnosticsDialogStore } from "./diagnosticsDialogStore";
import { CrashReportList, type CrashReportSource } from "./CrashReportList";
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
 * {@link crashReportMeta}, the same reading the Settings list uses. An agent's
 * report also names its agent in the title (#10171).
 *
 * Opened on a list ("Crash reports…": the gear menu's Help group and the
 * palette for this computer, #10198; an agent's menu and the palette for an
 * agent, #9170), it lists those reports in one {@link CrashReportList}; a
 * report viewed from there returns to the list when closed.
 */
export function CrashReportViewer() {
  const name = useDiagnosticsDialogStore((s) => s.viewedReport);
  const agentReport = useDiagnosticsDialogStore((s) => s.viewedAgentReport);
  const setViewedReport = useDiagnosticsDialogStore((s) => s.setViewedReport);
  const listAgentId = useDiagnosticsDialogStore((s) => s.viewedAgentReportsOf);
  const listLocal = useDiagnosticsDialogStore((s) => s.viewedLocalReports);
  const setViewedLocalReports = useDiagnosticsDialogStore((s) => s.setViewedLocalReports);
  const setViewedAgentReport = useDiagnosticsDialogStore((s) => s.setViewedAgentReport);
  const { remoteAgents } = useProjectedAgents();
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

  // A report opened from a list goes back to that list (#9170, #10198).
  const close = () => {
    if (agentReport && listAgentId) setViewedAgentReport(null);
    else if (name && listLocal) setViewedLocalReports(true);
    else setViewedReport(null);
  };
  const closeAll = () => setViewedReport(null);
  const listSource: CrashReportSource | null =
    agentReport !== null || name !== null
      ? null
      : listAgentId !== null
        ? {
            kind: "agent",
            agentId: listAgentId,
            agentName: remoteAgents.find((a) => a.id === listAgentId)?.name ?? listAgentId,
          }
        : listLocal
          ? { kind: "local" }
          : null;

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
  // An agent's report names its agent in the title (#10171), whether it was
  // opened from the agent's list or from its crash notice.
  const reportAgentName = agentId
    ? (remoteAgents.find((a) => a.id === agentId)?.name ?? agentId)
    : null;

  // #10197: the report is about this crash, as a crash screen's is (#9372).
  const handleReport = () => {
    closeAll();
    if (reportName && text !== null)
      openCrashReport({ name: reportName, text, agentName: reportAgentName });
    else openReportProblem();
  };

  if (listSource) {
    return (
      <Modal
        open
        onOpenChange={(open) => !open && closeAll()}
        size="lg"
        title={`Crash reports — ${listSource.kind === "agent" ? listSource.agentName : "This computer"}`}
        description={
          listSource.kind === "agent"
            ? "Crash reports saved on the agent's host, read over the existing connection"
            : "Crash reports saved on this computer, redacted, newest first"
        }
        data-testid="crash-report-viewer"
        footer={
          <>
            <Button variant="secondary" onClick={closeAll} data-testid="crash-report-viewer-close">
              Close
            </Button>
            <Button
              variant="secondary"
              icon={<MEANING_ICONS.exportDiagnostics size={ICON_SIZE.xs} />}
              onClick={() => {
                closeAll();
                openDiagnosticsExport();
              }}
              data-testid="crash-report-viewer-export"
            >
              Export diagnostics…
            </Button>
          </>
        }
      >
        <CrashReportList
          source={listSource}
          onView={(report) =>
            listSource.kind === "agent"
              ? setViewedAgentReport({ agentId: listSource.agentId, name: report })
              : setViewedReport(report)
          }
        />
      </Modal>
    );
  }

  return (
    <Modal
      open={name !== null || agentReport !== null}
      onOpenChange={(open) => !open && close()}
      size="lg"
      title={["Crash report", reportAgentName, when].filter(Boolean).join(" — ")}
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
              closeAll();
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
