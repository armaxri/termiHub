import { useCallback, useEffect, useState } from "react";
import { save } from "@/services/nativeDialog";
import { BreakableToken, Button, InlineStatus, Modal, rowClassName, toast } from "@/components/ui";
import {
  exportDiagnosticsBundle,
  listAgentCrashReports,
  listAgentLogs,
  previewDiagnosticsBundle,
  previewDiagnosticsEntry,
  readAgentCrashReport,
} from "@/services/api";
import { revealDownload, revealDownloadLabel } from "@/components/TransferQueue/revealDownload";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import type {
  AgentCrashReportRef,
  AgentCrashReports,
  AgentLogRef,
  AgentLogs,
  DiagnosticsBundleEntry,
  DiagnosticsExportResult,
} from "@/types/diagnostics";
import { errorMessage } from "@/utils/errorMessage";
import { MASKED_IDENTIFIERS_NOTE } from "@/utils/exportRedaction";
import { formatBytes } from "@/utils/formatters";
import { crashReportLabel, crashReportMeta } from "@/utils/crashReportName";
import { requestAgentRowAction } from "@/components/Sidebar/AgentNode/agentRowRequest";
import { AgentCrashReportsSection, agentReportKey } from "./AgentCrashReportsSection";
import { AgentLogsSection } from "./AgentLogsSection";
import {
  AgentsNotListedSection,
  type AgentListingFailure,
  type NotListedAgent,
} from "./AgentsNotListedSection";
import { useDiagnosticsDialogStore } from "./diagnosticsDialogStore";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import "./Diagnostics.css";

/** Default file name for a diagnostics bundle, dated so successive exports don't collide. */
export function defaultDiagnosticsFileName(now: Date = new Date()): string {
  return `termihub-diagnostics-${now.toISOString().slice(0, 10)}.zip`;
}

/** The remote reports that are still included (not excluded by the user). */
function selectedAgentReports(
  agents: AgentCrashReports[] | null,
  excluded: ReadonlySet<string>
): AgentCrashReportRef[] {
  return (agents ?? []).flatMap((a) =>
    a.supported && !a.error
      ? a.reports
          .filter((r) => !excluded.has(agentReportKey(a.agentId, r.name)))
          .map((r) => ({ agentId: a.agentId, name: r.name }))
      : []
  );
}

/** The log files of every agent whose logs are still included. */
function selectedAgentLogs(
  agents: AgentLogs[] | null,
  excluded: ReadonlySet<string>
): AgentLogRef[] {
  return (agents ?? []).flatMap((a) =>
    a.supported && !a.error && !excluded.has(a.agentId)
      ? a.logs.map((l) => ({ agentId: a.agentId, name: l.name }))
      : []
  );
}

/** Toggle `key` in an exclusion set: `include` removes it, otherwise adds it. */
function toggleExcluded(prev: ReadonlySet<string>, key: string, include: boolean) {
  const next = new Set(prev);
  if (include) next.delete(key);
  else next.add(key);
  return next;
}

/**
 * The redacted text of the entry being previewed (#7020): a bundle entry, or a
 * remote agent's crash report (`agentId`, #9170), keyed by `key`.
 */
interface PreviewTarget {
  key: string;
  name: string;
  /** Its name for people: the entry's path, or the report's agent and date. */
  label: string;
  agentId?: string;
}

/** What the read of the previewed entry gave, for the entry it was read for. */
type PreviewResult =
  | { key: string; state: "ready"; text: string }
  | { key: string; state: "error"; message: string };

/** No agents: the root crash screen's export lists this computer's files only. */
const NO_AGENTS: readonly NotListedAgent[] = [];

/** A sorted, stable key of the connected agents, to list them again when it changes. */
function connectedAgentsKey(agents: readonly { id: string; connectionState: string }[]): string {
  return agents
    .filter((a) => a.connectionState === "connected")
    .map((a) => a.id)
    .sort()
    .join("\n");
}

/**
 * Help → "Export diagnostics", wired to its store. The app mounts this one; see
 * {@link DiagnosticsExportModal} for what it shows. A saved zip is announced in
 * a toast once the dialog closed, unless a caller such as Report a problem
 * waits for the result and names the zip itself (#7020).
 */
export function DiagnosticsExportDialog() {
  const open = useDiagnosticsDialogStore((s) => s.exportOpen);
  const setOpen = useDiagnosticsDialogStore((s) => s.setExportOpen);
  const finishExport = useDiagnosticsDialogStore((s) => s.finishExport);
  // Report a problem waits for the result and names the zip itself (#7020).
  const returnsToCaller = useDiagnosticsDialogStore((s) => s.onExportDone !== null);
  // A result raised while the dialog is open lands in its status line and
  // vanishes with it (#5830), so it is raised once the dialog closed (#6718).
  const afterClose = useToastAfterClose(open);
  const { remoteAgents } = useProjectedAgents();

  const handleSaved = useCallback(
    (result: DiagnosticsExportResult) => {
      if (!returnsToCaller) {
        // toast-policy: no-in-place-surface — the bundle is a file on disk
        afterClose(() =>
          toast.success(`Diagnostics saved (${result.fileCount} files)`, {
            description: result.path,
            link: {
              label: revealDownloadLabel(),
              onClick: () => revealDownload(result.path),
              testId: "diagnostics-export-reveal",
            },
          })
        );
      }
      finishExport(result);
    },
    [returnsToCaller, afterClose, finishExport]
  );

  return (
    <DiagnosticsExportModal
      open={open}
      onOpenChange={setOpen}
      onSaved={handleSaved}
      remoteAgents={remoteAgents}
      onConnectAgent={(agentId) => requestAgentRowAction(agentId, "connect")}
    />
  );
}

/** Props for {@link DiagnosticsExportModal}. */
export interface DiagnosticsExportModalProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Open or close the dialog; Cancel closes it. */
  onOpenChange: (open: boolean) => void;
  /** The zip was saved. The caller closes the dialog and reports the result. */
  onSaved: (result: DiagnosticsExportResult) => void;
  /**
   * The saved remote agents, whose crash reports and logs the bundle can
   * include. `null` exports this computer's files only: the root crash screen
   * (#9372), where the agents' state is gone with the app tree.
   */
  remoteAgents: readonly NotListedAgent[] | null;
  /** Connect an agent that is not connected, to list its files. */
  onConnectAgent?: (agentId: string) => void;
}

/**
 * The "Export diagnostics" dialog without any store (#9372), so the root crash
 * screen can show the same review after the app's tree is gone. Lists exactly
 * which files the bundle
 * will contain, and shows any of them, redacted exactly as the zip will hold
 * it, when the user clicks its row (#7020) — including crash reports of already-connected remote agents,
 * each of which the user can exclude (#3574), and those agents' log files,
 * excludable per agent (#4519). Every saved agent is accounted for (#9170):
 * one that is not connected is named with Connect agent, the agent lists are
 * fetched again whenever an agent connects or disconnects, and a listing that
 * fails says why, with Retry — then, only when the user
 * confirms and picks a destination in the save dialog, writes a redacted zip
 * there. Nothing is sent anywhere.
 */
export function DiagnosticsExportModal({
  open,
  onOpenChange: setOpen,
  onSaved,
  remoteAgents: agentsOrNull,
  onConnectAgent,
}: DiagnosticsExportModalProps) {
  const localOnly = agentsOrNull === null;
  const remoteAgents = agentsOrNull ?? NO_AGENTS;
  const [entries, setEntries] = useState<DiagnosticsBundleEntry[] | null>(null);
  const [error, setError] = useState("");
  const [agentReports, setAgentReports] = useState<AgentCrashReports[] | null>(null);
  const [reportsError, setReportsError] = useState("");
  const [reportsAttempt, setReportsAttempt] = useState(0);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [agentLogs, setAgentLogs] = useState<AgentLogs[] | null>(null);
  const [logsError, setLogsError] = useState("");
  const [logsAttempt, setLogsAttempt] = useState(0);
  const [excludedLogs, setExcludedLogs] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null);
  const connectedKey = connectedAgentsKey(remoteAgents);

  useEffect(() => {
    setPreview(null);
    setEntries(null);
    setError("");
    setAgentReports(null);
    setReportsError("");
    setExcluded(new Set());
    setAgentLogs(null);
    setLogsError("");
    setExcludedLogs(new Set());
    if (!open) return;
    let cancelled = false;
    previewDiagnosticsBundle()
      .then((list) => {
        if (!cancelled) setEntries(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(`Could not list the diagnostics files: ${errorMessage(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Agent reports and logs load separately so a slow agent never delays the
  // preview, and again when an agent connects or disconnects (#9170): one that
  // reconnects after a rolled-back update is listed once it is back. A failed
  // listing says why instead of looking like "no agents".
  useEffect(() => {
    if (!open || localOnly) return;
    let cancelled = false;
    listAgentCrashReports()
      .then((list) => {
        if (cancelled) return;
        setAgentReports(list);
        setReportsError("");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setAgentReports((prev) => prev ?? []);
        setReportsError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [open, localOnly, connectedKey, reportsAttempt]);

  useEffect(() => {
    if (!open || localOnly) return;
    let cancelled = false;
    listAgentLogs()
      .then((list) => {
        if (cancelled) return;
        setAgentLogs(list);
        setLogsError("");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setAgentLogs((prev) => prev ?? []);
        setLogsError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [open, localOnly, connectedKey, logsAttempt]);

  const agentName = useCallback(
    (agentId: string) => remoteAgents.find((a) => a.id === agentId)?.name ?? agentId,
    [remoteAgents]
  );

  // The redacted text of the clicked entry, from the same pass the zip uses;
  // an agent's report is read over its connection, redacted again here (#9170).
  useEffect(() => {
    if (!preview) return;
    const { key, name, agentId } = preview;
    let cancelled = false;
    const read = agentId ? readAgentCrashReport(agentId, name) : previewDiagnosticsEntry(name);
    read
      .then((text) => {
        if (!cancelled) setPreviewResult({ key, state: "ready", text });
      })
      .catch((err: unknown) => {
        if (!cancelled) setPreviewResult({ key, state: "error", message: errorMessage(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [preview]);
  const shown = preview && previewResult?.key === preview.key ? previewResult : null;

  const handlePreview = useCallback((name: string) => {
    setPreview((prev) => (prev?.key === name ? null : { key: name, name, label: name }));
  }, []);

  const handleAgentReportView = useCallback(
    (agentId: string, name: string) => {
      const key = agentReportKey(agentId, name);
      const label = `${agentName(agentId)}: ${crashReportLabel(name, crashReportMeta(name, null))}`;
      setPreview((prev) => (prev?.key === key ? null : { key, name, label, agentId }));
    },
    [agentName]
  );

  // Every saved agent that is not connected, and so not listed (#9170).
  const listed = new Set([
    ...(agentReports ?? []).map((a) => a.agentId),
    ...(agentLogs ?? []).map((a) => a.agentId),
  ]);
  const notListed =
    agentReports === null || agentLogs === null
      ? []
      : remoteAgents.filter((a) => a.connectionState !== "connected" && !listed.has(a.id));
  const failures: AgentListingFailure[] = [];
  if (reportsError) {
    failures.push({
      what: "crash reports",
      reason: reportsError,
      onRetry: () => setReportsAttempt((n) => n + 1),
      testId: "diagnostics-agent-reports-error",
    });
  }
  if (logsError) {
    failures.push({
      what: "log files",
      reason: logsError,
      onRetry: () => setLogsAttempt((n) => n + 1),
      testId: "diagnostics-agent-logs-error",
    });
  }

  const handleToggle = useCallback((key: string, include: boolean) => {
    setExcluded((prev) => toggleExcluded(prev, key, include));
  }, []);

  const handleLogToggle = useCallback((agentId: string, include: boolean) => {
    setExcludedLogs((prev) => toggleExcluded(prev, agentId, include));
  }, []);

  const handleSave = useCallback(async () => {
    const destination = await save({
      defaultPath: defaultDiagnosticsFileName(),
      filters: [{ name: "Zip archive", extensions: ["zip"] }],
    });
    if (!destination) return;
    try {
      const result = localOnly
        ? await exportDiagnosticsBundle(destination)
        : await exportDiagnosticsBundle(
            destination,
            selectedAgentReports(agentReports, excluded),
            selectedAgentLogs(agentLogs, excludedLogs)
          );
      onSaved(result);
    } catch (err) {
      const message = errorMessage(err);
      setError(`Export failed: ${message}`);
      throw err;
    }
  }, [onSaved, localOnly, agentReports, excluded, agentLogs, excludedLogs]);

  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      size="lg"
      title="Export diagnostics"
      description="Choose where to save a redacted diagnostics bundle"
      data-testid="diagnostics-export-dialog"
      footer={
        <>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSave}
            errorToast={false}
            pendingLabel="Saving…"
            disabled={entries === null}
            data-testid="diagnostics-export-save"
          >
            Save…
          </Button>
        </>
      }
    >
      <p className="diagnostics__note">
        termiHub never sends diagnostics anywhere. This creates a zip on your computer that you can
        attach to a bug report. {MASKED_IDENTIFIERS_NOTE} Terminal session content is never
        included.
      </p>
      <p className="diagnostics__note">
        The bundle will contain these files. Click one to see exactly what the zip will hold.
      </p>
      {localOnly && (
        <p className="diagnostics__note" data-testid="diagnostics-export-local-only">
          Only this computer&apos;s files: remote agents are not included.
        </p>
      )}
      {entries === null && !error && <p className="diagnostics__note">Gathering files…</p>}
      {entries && (
        <ul className="diagnostics__list" data-testid="diagnostics-export-files">
          {entries.map((e) => (
            <li key={e.name}>
              <button
                type="button"
                className={`${rowClassName({
                  selected: preview?.key === e.name,
                  onSecondary: true,
                })} diagnostics__row diagnostics__row--button`}
                aria-pressed={preview?.key === e.name}
                onClick={() => handlePreview(e.name)}
                data-testid={`diagnostics-export-entry-${e.name}`}
              >
                <BreakableToken className="diagnostics__name" text={e.name} />
                <span className="diagnostics__meta">
                  {e.description} · {formatBytes(e.size)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {preview && (
        <div className="diagnostics__preview" data-testid="diagnostics-export-preview">
          <p className="diagnostics__note">
            <BreakableToken className="diagnostics__name" text={preview.label} />, as the zip will
            hold it:
          </p>
          {shown?.state === "error" ? (
            <InlineStatus
              kind="error"
              role="alert"
              message={`Could not preview ${preview.label}: ${shown.message}`}
            />
          ) : (
            <pre className="diagnostics__report" data-testid="diagnostics-export-preview-text">
              {shown?.state === "ready" ? shown.text : "Loading…"}
            </pre>
          )}
        </div>
      )}
      {!localOnly && (
        <>
          <AgentCrashReportsSection
            agents={agentReports}
            agentName={agentName}
            excluded={excluded}
            onToggle={handleToggle}
            onView={handleAgentReportView}
          />
          <AgentLogsSection
            agents={agentLogs}
            agentName={agentName}
            excluded={excludedLogs}
            onToggle={handleLogToggle}
          />
          <AgentsNotListedSection
            agents={notListed}
            failures={failures}
            onConnect={(agentId) => onConnectAgent?.(agentId)}
          />
        </>
      )}
      {error && (
        <InlineStatus kind="error" role="alert" message={error} testId="diagnostics-export-error" />
      )}
    </Modal>
  );
}
