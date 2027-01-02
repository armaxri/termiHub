import { useState, type ReactNode, type Ref } from "react";
import { Play, RotateCcw, Save } from "lucide-react";
import { Button, InlineStatus } from "@/components/ui";
import type { HttpMonitorState } from "@/types/network";
import type { RemoteAgentDefinition } from "@/types/connection";
import { t, tf } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { HttpMonitorFields } from "./HttpMonitorFields";
import { draftErrors, type HttpMonitorDraft } from "./httpMonitorDraft";
import { monitorRowName } from "./monitorRow";

/**
 * What the form does (#6341, #6343): add a new monitor, edit a saved one in
 * place, or set up again one whose machine cannot be read (also in place, #6347).
 */
export type HttpMonitorEditorMode =
  | { kind: "new" }
  | { kind: "edit"; monitor: HttpMonitorState }
  | { kind: "repair"; monitor: HttpMonitorState };

/** A line beside the actions saying what the last save did. */
export interface SavedStatus {
  /** The saved monitor's name (its URL when it has none). */
  name: string;
  /** The saved monitor's id, to read its current state from the list. */
  monitorId: string;
  /** Whether the save started (or restarted) it, so the line says it runs. */
  ran: boolean;
  /** Saved, but its start was refused (#10199): the line warns, it is no success. */
  notStarted?: boolean;
  message: string;
  detail?: string;
}

/**
 * The tone of the line saying what the last save did: a success, or a
 * warning when it was saved but not started (#10199); `info` when it did not
 * start because its agent is offline (#10222), the tone of the reason under
 * it, which is no failure.
 */
export function savedStatusKind(
  saved: SavedStatus | null,
  agentOffline: boolean
): "success" | "info" | "warning" {
  if (!saved?.notStarted) return "success";
  return agentOffline ? "info" : "warning";
}

interface HttpMonitorEditorProps {
  mode: HttpMonitorEditorMode;
  draft: HttpMonitorDraft;
  onChange: (patch: Partial<HttpMonitorDraft>) => void;
  agents: RemoteAgentDefinition[];
  urlRef?: Ref<HTMLInputElement>;
}

/** A monitor's name for headings, without a bare URL's trailing slash. */
export function monitorTitle(monitor: HttpMonitorState): string {
  return monitorRowName(monitor).replace(/\/$/, "");
}

/**
 * The page's title while the form shows (#9094, #9934): "New monitor", a
 * saved one's name, as a saved service's editor is headed, or "Set up <name>
 * again".
 */
export function httpMonitorEditorTitle(mode: HttpMonitorEditorMode): string {
  if (mode.kind === "edit") return monitorTitle(mode.monitor);
  if (mode.kind === "repair")
    return tf("monitor.repair.title", { name: monitorTitle(mode.monitor) });
  return t("monitor.form.title");
}

/**
 * The HTTP monitor form's fields, inside the service editors' shell (#9934):
 * the shell heads it and pins its actions ({@link HttpMonitorEditorActions})
 * and their status row ({@link HttpMonitorEditorNote}) at its foot.
 */
export function HttpMonitorEditor({
  mode,
  draft,
  onChange,
  agents,
  urlRef,
}: HttpMonitorEditorProps) {
  // The URL says it is wrong once it was left, not before it was typed.
  const [urlLeft, setUrlLeft] = useState(false);
  return (
    <section
      className="network-panel__editor"
      aria-label={httpMonitorEditorTitle(mode)}
      data-testid="http-monitor-editor"
      data-mode={mode.kind}
    >
      <HttpMonitorFields
        draft={draft}
        onChange={onChange}
        errors={draftErrors(draft, urlLeft)}
        agents={agents}
        urlRef={urlRef}
        onUrlLeft={() => setUrlLeft(true)}
      />
    </section>
  );
}

interface HttpMonitorEditorNoteProps {
  mode: HttpMonitorEditorMode;
  saved: SavedStatus | null;
  /** The saved line's tone ({@link savedStatusKind}). */
  savedKind?: "success" | "info" | "warning";
  /** A failed save or start (#8434), beside the button that ran it. */
  failure?: ReactNode;
}

/**
 * The footer's status row (#9934): a failed save, what setting one up again
 * keeps, or what the last save did. `null` when there is nothing to say.
 */
export function HttpMonitorEditorNote({
  mode,
  saved,
  savedKind,
  failure,
}: HttpMonitorEditorNoteProps) {
  if (failure) return <>{failure}</>;
  if (mode.kind === "repair") {
    return (
      <span data-testid="http-monitor-repair-note">
        {tf("monitor.form.repairKeeps", { name: monitorTitle(mode.monitor) })}
      </span>
    );
  }
  if (!saved) return null;
  return (
    <InlineStatus
      kind={savedKind ?? savedStatusKind(saved, false)}
      message={saved.message}
      detail={saved.detail}
      testId="http-monitor-saved"
    />
  );
}

interface HttpMonitorEditorActionsProps {
  mode: HttpMonitorEditorMode;
  draft: HttpMonitorDraft;
  /** Save, then run: start a new or stopped one, restart a running one. */
  onSaveAndRun: () => Promise<void>;
  /** Save a stopped saved monitor without starting it. */
  onSave: () => Promise<void>;
  /**
   * Leave the form: editing or setting up again makes it a new monitor's
   * again; a new one's form folds back to the open monitor. A new monitor
   * with no monitor to go back to has none.
   */
  onCancel?: () => void;
}

/**
 * The form's actions in the shell's pinned footer, always on screen (#9934):
 * Cancel, Save and Save and start, or Save and restart while the edited
 * monitor runs (#6343).
 */
export function HttpMonitorEditorActions({
  mode,
  draft,
  onSaveAndRun,
  onSave,
  onCancel,
}: HttpMonitorEditorActionsProps) {
  const valid = draftErrors(draft, false).valid;
  const editing = mode.kind === "edit" ? mode.monitor : null;
  const running = editing?.running ?? false;
  return (
    <>
      {onCancel && (
        <Button variant="secondary" onClick={onCancel} data-testid={CANCEL_TEST_ID[mode.kind]}>
          {t("service.action.cancel")}
        </Button>
      )}
      {editing && !running && (
        <Button
          variant="secondary"
          icon={<Save size={ICON_SIZE.sm} />}
          pendingLabel="Saving…"
          errorToast={false}
          disabled={!valid}
          onClick={onSave}
          data-testid="http-monitor-save"
        >
          {t("monitor.form.save")}
        </Button>
      )}
      <Button
        variant="primary"
        icon={running ? <RotateCcw size={ICON_SIZE.sm} /> : <Play size={ICON_SIZE.sm} />}
        pendingLabel={running ? "Restarting…" : "Starting…"}
        errorToast={false}
        successFlash={false}
        type="submit"
        disabled={!valid}
        onClick={onSaveAndRun}
        data-testid="http-monitor-start"
      >
        {t(running ? "monitor.form.saveAndRestart" : "monitor.form.saveAndStart")}
      </Button>
    </>
  );
}

const CANCEL_TEST_ID: Record<HttpMonitorEditorMode["kind"], string> = {
  new: "http-monitor-new-cancel",
  edit: "http-monitor-edit-cancel",
  repair: "http-monitor-repair-cancel",
};
