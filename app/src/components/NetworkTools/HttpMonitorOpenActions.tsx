import { Pause, Pencil, Play } from "lucide-react";
import { Button, DeleteMenuItem, RowMenuButton, StopIcon } from "@/components/ui";
import type { HttpMonitorState } from "@/types/network";
import { t, tf } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { MonitorRunActions } from "./monitorRow";

interface HttpMonitorOpenActionsProps {
  /** The open monitor; none while a just-started one is not listed yet. */
  monitor?: HttpMonitorState;
  /** What can be run now. */
  runs: MonitorRunActions;
  /**
   * The id of the line saying why Start is held back (#10222): its agent is
   * offline. Start then shows, off with that reason, as a network tool's
   * Start on an offline agent (#8337).
   */
  startHeldBackBy?: string;
  /** It is in the form already (#9093): no Edit, which would reset the draft. */
  inForm?: boolean;
  onEdit: () => void;
  onPause: () => Promise<void>;
  onResume: () => Promise<void>;
  onStop: () => Promise<void>;
  onDelete: () => void;
}

/**
 * What can be done with the monitor the page shows (#7955): Edit, Pause,
 * Start or Resume, Stop, and a "…" menu with Delete…, on its header. Stop is a
 * plain action like Pause, as a service's (#9934): stopping loses nothing; the
 * one destructive action is the menu's danger item, as on every saved item. The sidebar is the one list
 * of monitors; this is the header of the one that is open. Edit is left out
 * while it is in the form, so it never throws away a draft (#9093), and each
 * button's accessible name starts with its visible verb (WCAG 2.5.3).
 */
export function HttpMonitorOpenActions({
  monitor,
  runs,
  startHeldBackBy,
  inForm = false,
  onEdit,
  onPause,
  onResume,
  onStop,
  onDelete,
}: HttpMonitorOpenActionsProps) {
  const label = monitor ? monitor.config.name?.trim() || monitor.config.url : undefined;
  // A paused one resumes; a stopped one starts: the name says the verb shown.
  const resumeVerb = monitor?.paused ? "Resume" : "Start";
  return (
    <span className="network-panel__open-actions" data-testid="http-monitor-actions">
      {monitor && label && !inForm && (
        <Button
          variant="ghost"
          size="sm"
          icon={<Pencil size={ICON_SIZE.sm} />}
          onClick={onEdit}
          aria-label={`Edit monitor ${label}`}
          data-testid="http-monitor-edit"
        >
          {t("monitor.action.edit")}
        </Button>
      )}
      {runs.pause && (
        <Button
          variant="ghost"
          size="sm"
          icon={<Pause size={ICON_SIZE.sm} />}
          errorToast={false}
          onClick={onPause}
          aria-label={label ? `Pause monitoring ${label}` : undefined}
          data-testid="http-monitor-pause"
        >
          Pause
        </Button>
      )}
      {(runs.resume || startHeldBackBy) && (
        <Button
          variant="ghost"
          size="sm"
          icon={<Play size={ICON_SIZE.sm} />}
          errorToast={false}
          onClick={onResume}
          disabledReasonId={startHeldBackBy}
          {...(startHeldBackBy && { "data-blocked": "run-location" })}
          aria-label={label ? `${resumeVerb} monitoring ${label}` : undefined}
          data-testid="http-monitor-resume"
        >
          {resumeVerb}
        </Button>
      )}
      {runs.stop && (
        <Button
          variant="ghost"
          size="sm"
          icon={<StopIcon size={ICON_SIZE.sm} />}
          pendingLabel="Stopping…"
          errorToast={false}
          onClick={onStop}
          aria-label={label ? `Stop monitoring ${label}` : undefined}
          data-testid="http-monitor-stop"
        >
          Stop
        </Button>
      )}
      {monitor && label && (
        <RowMenuButton
          label={tf("rowMenu.more", { name: label })}
          testId="http-monitor-more"
          contentTestId="http-monitor-menu"
          items={
            // Its only item, and so its last (#9714).
            <>
              <DeleteMenuItem onSelect={onDelete} separated={false} testId="http-monitor-delete" />
            </>
          }
        />
      )}
    </span>
  );
}
