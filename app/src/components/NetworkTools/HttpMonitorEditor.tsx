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
  message: string;
  detail?: string;
}

interface HttpMonitorEditorProps {
  mode: HttpMonitorEditorMode;
  draft: HttpMonitorDraft;
  onChange: (patch: Partial<HttpMonitorDraft>) => void;
  agents: RemoteAgentDefinition[];
  saved: SavedStatus | null;
  urlRef?: Ref<HTMLInputElement>;
  /** Save, then run: start a new or stopped one, restart a running one. */
  onSaveAndRun: () => Promise<void>;
  /** Save a stopped saved monitor without starting it. */
  onSave: () => Promise<void>;
  /** Leave editing / setting up again: the form is a new monitor's again. */
  onCancel: () => void;
  /** A failed save or start (#8434), shown right above the actions that ran it. */
  failure?: ReactNode;
}

/** A monitor's name for headings, without a bare URL's trailing slash. */
export function monitorTitle(monitor: HttpMonitorState): string {
  return monitorRowName(monitor).replace(/\/$/, "");
}

/**
 * The HTTP monitor form, in the one style of the service editors: what it is
 * for on top ("New monitor", "Edit <name>" or "Set up <name> again", #9094),
 * Run on, the fields, a failed save right above its actions (#8434), and its
 * actions at its foot: Cancel, Save and Save and start, or Save and restart
 * while the edited monitor runs (#6343).
 */
export function HttpMonitorEditor({
  mode,
  draft,
  onChange,
  agents,
  saved,
  urlRef,
  onSaveAndRun,
  onSave,
  onCancel,
  failure,
}: HttpMonitorEditorProps) {
  // The URL says it is wrong once it was left, not before it was typed.
  const [urlLeft, setUrlLeft] = useState(false);
  const errors = draftErrors(draft, urlLeft);
  const editing = mode.kind === "edit" ? mode.monitor : null;
  const running = editing?.running ?? false;
  // One heading per mode, saying what the form does (#9094).
  const title =
    mode.kind === "edit"
      ? tf("monitor.form.editTitle", { name: monitorTitle(mode.monitor) })
      : mode.kind === "repair"
        ? tf("monitor.repair.title", { name: monitorTitle(mode.monitor) })
        : t("monitor.form.title");

  return (
    <section
      className="network-panel__editor"
      aria-labelledby="http-monitor-form-title"
      data-testid="http-monitor-editor"
      data-mode={mode.kind}
    >
      <div
        className="ui-section-label network-panel__section-title"
        id="http-monitor-form-title"
        data-testid="http-monitor-form-title"
      >
        {title}
      </div>
      <HttpMonitorFields
        draft={draft}
        onChange={onChange}
        errors={errors}
        agents={agents}
        urlRef={urlRef}
        onUrlLeft={() => setUrlLeft(true)}
      />
      {failure}
      <div className="network-panel__editor-actions">
        {mode.kind === "repair" ? (
          <span className="network-panel__editor-note" data-testid="http-monitor-repair-note">
            {tf("monitor.form.repairKeeps", { name: monitorTitle(mode.monitor) })}
          </span>
        ) : (
          <InlineStatus
            kind="success"
            message={saved?.message ?? null}
            detail={saved?.detail}
            testId="http-monitor-saved"
          />
        )}
        {mode.kind !== "new" && (
          <Button
            variant="secondary"
            size="sm"
            onClick={onCancel}
            data-testid={
              mode.kind === "repair" ? "http-monitor-repair-cancel" : "http-monitor-edit-cancel"
            }
          >
            Cancel
          </Button>
        )}
        {editing && !running && (
          <Button
            variant="secondary"
            size="sm"
            icon={<Save size={ICON_SIZE.sm} />}
            pendingLabel="Saving…"
            errorToast={false}
            disabled={!errors.valid}
            onClick={onSave}
            data-testid="http-monitor-save"
          >
            {t("monitor.form.save")}
          </Button>
        )}
        <Button
          variant="primary"
          size="sm"
          icon={running ? <RotateCcw size={ICON_SIZE.sm} /> : <Play size={ICON_SIZE.sm} />}
          pendingLabel={running ? "Restarting…" : "Starting…"}
          errorToast={false}
          successFlash={false}
          type="submit"
          disabled={!errors.valid}
          onClick={onSaveAndRun}
          data-testid="http-monitor-start"
        >
          {t(running ? "monitor.form.saveAndRestart" : "monitor.form.saveAndStart")}
        </Button>
      </div>
    </section>
  );
}
