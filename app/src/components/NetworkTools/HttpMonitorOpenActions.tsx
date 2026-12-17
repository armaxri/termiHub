import { Pause, Pencil, Play, StopCircle, Trash2 } from "lucide-react";
import { Button } from "@/components/ui";
import type { HttpMonitorState } from "@/types/network";
import { t } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { MonitorRunActions } from "./monitorRow";

interface HttpMonitorOpenActionsProps {
  /** The open monitor; none while a just-started one is not listed yet. */
  monitor?: HttpMonitorState;
  /** What can be run now. */
  runs: MonitorRunActions;
  onEdit: () => void;
  onPause: () => Promise<void>;
  onResume: () => Promise<void>;
  onStop: () => Promise<void>;
  onDelete: () => void;
}

/**
 * What can be done with the monitor the page shows (#7955): Edit, Pause,
 * Start or Resume, Stop and Delete, on its header. The sidebar is the one list
 * of monitors; this is the header of the one that is open.
 */
export function HttpMonitorOpenActions({
  monitor,
  runs,
  onEdit,
  onPause,
  onResume,
  onStop,
  onDelete,
}: HttpMonitorOpenActionsProps) {
  const label = monitor ? monitor.config.name?.trim() || monitor.config.url : undefined;
  return (
    <span className="network-panel__open-actions" data-testid="http-monitor-actions">
      {monitor && label && (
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
      {runs.resume && (
        <Button
          variant="ghost"
          size="sm"
          icon={<Play size={ICON_SIZE.sm} />}
          errorToast={false}
          onClick={onResume}
          aria-label={label ? `Resume monitoring ${label}` : undefined}
          data-testid="http-monitor-resume"
        >
          {monitor?.paused ? "Resume" : "Start"}
        </Button>
      )}
      {runs.stop && (
        <Button
          variant="danger"
          size="sm"
          icon={<StopCircle size={ICON_SIZE.sm} />}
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
        <Button
          variant="ghost"
          size="sm"
          icon={<Trash2 size={ICON_SIZE.sm} />}
          onClick={onDelete}
          aria-label={`Delete monitor ${label}`}
          data-testid="http-monitor-delete"
        >
          Delete
        </Button>
      )}
    </span>
  );
}
