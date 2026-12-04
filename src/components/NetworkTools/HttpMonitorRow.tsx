import { Play, Pause, Pencil, StopCircle, Trash2, LineChart } from "lucide-react";
import { BreakableToken, Button } from "@/components/ui";
import type { HttpMonitorState } from "@/types/network";
import { t, tf } from "@/i18n/catalog";
import { monitorLastResult, monitorRowMarker } from "./monitorRow";
import "@/components/ServiceListItem/ServiceListItem.css";
import type { MonitorNextStep, MonitorRunActions } from "./monitorRow";
import { clock } from "@/utils/clock";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface HttpMonitorRowProps {
  monitor: HttpMonitorState;
  /** The machine it runs on, by name; `undefined` for this computer (#6039). */
  runsOn?: string;
  /** Whether termiHub cannot read where it runs. */
  whereUnknown?: boolean;
  /** Now, for the age of the last check. */
  now?: number;
  /** What can be run now (F-009). */
  runs: MonitorRunActions;
  /** What helps with its reason (F-009). */
  nextSteps: MonitorNextStep[];
  onNextStep: (step: MonitorNextStep["id"], id: string) => void;
  onShow: (id: string) => void;
  /** Load it into the page's form to change its settings in place (#6343). */
  onEdit: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onStop: (id: string) => void;
  onRemove: (id: string) => void;
}

/**
 * One row of the HTTP monitor panel's monitor list, in the words of a Services
 * row (F-009): the URL and the state word, how and where it checks, why it does
 * not with the next step, and the actions that can be done now, labelled, on a
 * line of their own.
 */
export function HttpMonitorRow({
  monitor: m,
  runsOn,
  whereUnknown = false,
  now = clock.now(),
  runs,
  nextSteps,
  onNextStep,
  onShow,
  onEdit,
  onPause,
  onResume,
  onStop,
  onRemove,
}: HttpMonitorRowProps) {
  const id = m.config.id;
  // Titled by the name the user gave it, as in the sidebar; its URL is then
  // said in the meta line (R-032).
  const name = m.config.name?.trim();
  const label = name || m.config.url;
  // One word for the state of the monitor, about its site (F-009 round 2).
  const marker = monitorRowMarker(m, now);
  // Stopped after a failed check: the reason line says the failed check, so
  // the state word says only that it is stopped, not the failure twice (rows-3).
  const state =
    marker.kind === "lastCheckFailed"
      ? { kind: "stopped" as const, label: t("monitor.marker.stopped") }
      : marker;
  const last = monitorLastResult(m, now);
  const where = runsOn
    ? tf("monitor.row.onAgent", { machine: runsOn })
    : t(whereUnknown ? "monitor.row.whereUnknown" : "monitor.row.here");
  // A failed check says why, as a reason line; a good one is in the meta line.
  const reason =
    m.reason ??
    ((marker.kind === "down" || marker.kind === "lastCheckFailed") && last
      ? capitalize(last)
      : undefined);
  return (
    <div className="http-monitor-row" data-testid={`monitor-row-${id}`}>
      <div className="http-monitor-row__head">
        <span
          className={`http-monitor-row__url${name ? " http-monitor-row__url--name" : ""}`}
          title={m.config.url}
          data-testid={`monitor-title-${id}`}
        >
          {label}
        </span>
        <span
          className="http-monitor-row__state"
          data-state={state.kind}
          data-testid={`monitor-state-${id}`}
        >
          {state.label}
        </span>
      </div>
      <span className="http-monitor-row__meta">
        <BreakableToken
          text={`${name ? `${m.config.url} · ` : ""}${m.config.method} · every ${
            m.config.intervalMs / 1000
          }s · ${where}${marker.kind === "up" && last ? ` · ${last}` : ""}`}
        />
      </span>
      {(reason || nextSteps.length > 0) && (
        <span className="http-monitor-row__reason" data-state={marker.kind}>
          <span data-testid={`monitor-reason-${id}`}>
            {reason && <BreakableToken text={reason} />}
          </span>
          {nextSteps.map((step) => (
            <span key={step.id}>
              {" "}
              <button
                type="button"
                className="service-row__next"
                onClick={() => onNextStep(step.id, id)}
                data-testid={`monitor-step-${step.id}-${id}`}
              >
                {step.label}
              </button>
            </span>
          ))}
        </span>
      )}
      <div className="http-monitor-row__actions" data-testid={`monitor-actions-${id}`}>
        <Button
          variant="ghost"
          size="sm"
          icon={<LineChart size={ICON_SIZE.xs} />}
          onClick={() => onShow(id)}
          aria-label={`Show checks for ${label}`}
          data-testid={`monitor-show-${id}`}
        >
          Show checks
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon={<Pencil size={ICON_SIZE.xs} />}
          onClick={() => onEdit(id)}
          aria-label={`Edit monitor ${label}`}
          data-testid={`monitor-edit-${id}`}
        >
          {t("monitor.action.edit")}
        </Button>
        {runs.pause && (
          <Button
            variant="ghost"
            size="sm"
            icon={<Pause size={ICON_SIZE.xs} />}
            onClick={() => onPause(id)}
            aria-label={`Pause monitoring ${label}`}
          >
            Pause
          </Button>
        )}
        {runs.resume && (
          <Button
            variant="ghost"
            size="sm"
            icon={<Play size={ICON_SIZE.xs} />}
            onClick={() => onResume(id)}
            aria-label={`Resume monitoring ${label}`}
            data-testid={`monitor-resume-${id}`}
          >
            {m.paused ? "Resume" : "Start"}
          </Button>
        )}
        {runs.stop && (
          <Button
            variant="ghost"
            size="sm"
            icon={<StopCircle size={ICON_SIZE.xs} />}
            onClick={() => onStop(id)}
            aria-label={`Stop monitoring ${label}`}
          >
            Stop
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          icon={<Trash2 size={ICON_SIZE.xs} />}
          onClick={() => onRemove(id)}
          aria-label={`Delete monitor ${label}`}
          data-testid={`monitor-remove-${id}`}
        >
          Delete
        </Button>
      </div>
    </div>
  );
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
