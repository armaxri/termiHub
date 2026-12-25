import { useCallback, useEffect, useState } from "react";
import { save } from "@/services/nativeDialog";
import { BreakableToken, Button, InlineStatus, Modal, rowClassName, toast } from "@/components/ui";
import {
  exportDiagnosticsBundle,
  listAgentCrashReports,
  listAgentLogs,
  previewDiagnosticsBundle,
  previewDiagnosticsEntry,
} from "@/services/api";
import { revealDownload, revealDownloadLabel } from "@/components/TransferQueue/revealDownload";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import type {
  AgentCrashReportRef,
  AgentCrashReports,
  AgentLogRef,
  AgentLogs,
  DiagnosticsBundleEntry,
} from "@/types/diagnostics";
import { errorMessage } from "@/utils/errorMessage";
import { MASKED_IDENTIFIERS_NOTE } from "@/utils/exportRedaction";
import { formatBytes } from "@/utils/formatters";
import { AgentCrashReportsSection, agentReportKey } from "./AgentCrashReportsSection";
import { AgentLogsSection } from "./AgentLogsSection";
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

/** The redacted text of the entry being previewed (#7020). */
type EntryPreview =
  | { name: string; state: "loading" }
  | { name: string; state: "ready"; text: string }
  | { name: string; state: "error"; message: string };

/**
 * Help → "Export diagnostics". Lists exactly which files the bundle
 * will contain, and shows any of them, redacted exactly as the zip will hold
 * it, when the user clicks its row (#7020) — including crash reports of already-connected remote agents,
 * each of which the user can exclude (#3574), and those agents' log files,
 * excludable per agent (#4519) — then, only when the user
 * confirms and picks a destination in the save dialog, writes a redacted zip
 * there. Nothing is sent anywhere.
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
  const [entries, setEntries] = useState<DiagnosticsBundleEntry[] | null>(null);
  const [error, setError] = useState("");
  const [agentReports, setAgentReports] = useState<AgentCrashReports[] | null>(null);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [agentLogs, setAgentLogs] = useState<AgentLogs[] | null>(null);
  const [excludedLogs, setExcludedLogs] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState<EntryPreview | null>(null);
  const { remoteAgents } = useProjectedAgents();

  useEffect(() => {
    setPreview(null);
    setEntries(null);
    setError("");
    setAgentReports(null);
    setExcluded(new Set());
    setAgentLogs(null);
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
    // Agent reports load separately so a slow agent never delays the preview.
    listAgentCrashReports()
      .then((list) => {
        if (!cancelled) setAgentReports(list);
      })
      .catch(() => {
        if (!cancelled) setAgentReports([]);
      });
    listAgentLogs()
      .then((list) => {
        if (!cancelled) setAgentLogs(list);
      })
      .catch(() => {
        if (!cancelled) setAgentLogs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const agentName = useCallback(
    (agentId: string) => remoteAgents.find((a) => a.id === agentId)?.name ?? agentId,
    [remoteAgents]
  );

  // The redacted text of the clicked entry, from the same pass the zip uses.
  const previewName = preview?.name ?? null;
  useEffect(() => {
    if (!previewName) return;
    let cancelled = false;
    previewDiagnosticsEntry(previewName)
      .then((text) => {
        if (!cancelled) setPreview({ name: previewName, state: "ready", text });
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setPreview({ name: previewName, state: "error", message: errorMessage(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [previewName]);

  const handlePreview = useCallback((name: string) => {
    setPreview((prev) => (prev?.name === name ? null : { name, state: "loading" }));
  }, []);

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
      const result = await exportDiagnosticsBundle(
        destination,
        selectedAgentReports(agentReports, excluded),
        selectedAgentLogs(agentLogs, excludedLogs)
      );
      if (!returnsToCaller) {
        // toast-policy: no-in-place-surface — the bundle is a file on disk
        afterClose(() =>
          toast.success(`Diagnostics saved (${result.fileCount} files)`, {
            description: result.path,
            action: {
              label: revealDownloadLabel(),
              onClick: () => revealDownload(result.path),
              testId: "diagnostics-export-reveal",
            },
          })
        );
      }
      finishExport(result);
    } catch (err) {
      const message = errorMessage(err);
      setError(`Export failed: ${message}`);
      throw err;
    }
  }, [finishExport, returnsToCaller, agentReports, excluded, agentLogs, excludedLogs, afterClose]);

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
      {entries === null && !error && <p className="diagnostics__note">Gathering files…</p>}
      {entries && (
        <ul className="diagnostics__list" data-testid="diagnostics-export-files">
          {entries.map((e) => (
            <li key={e.name}>
              <button
                type="button"
                className={`${rowClassName({
                  selected: preview?.name === e.name,
                  onSecondary: true,
                })} diagnostics__row diagnostics__row--button`}
                aria-pressed={preview?.name === e.name}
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
            <BreakableToken className="diagnostics__name" text={preview.name} />, as the zip will
            hold it:
          </p>
          {preview.state === "error" ? (
            <InlineStatus
              kind="error"
              role="alert"
              message={`Could not preview ${preview.name}: ${preview.message}`}
            />
          ) : (
            <pre className="diagnostics__report" data-testid="diagnostics-export-preview-text">
              {preview.state === "ready" ? preview.text : "Loading…"}
            </pre>
          )}
        </div>
      )}
      <AgentCrashReportsSection
        agents={agentReports}
        agentName={agentName}
        excluded={excluded}
        onToggle={handleToggle}
      />
      <AgentLogsSection
        agents={agentLogs}
        agentName={agentName}
        excluded={excludedLogs}
        onToggle={handleLogToggle}
      />
      {error && (
        <InlineStatus kind="error" role="alert" message={error} testId="diagnostics-export-error" />
      )}
    </Modal>
  );
}
