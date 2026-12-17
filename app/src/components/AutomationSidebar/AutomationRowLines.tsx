import { Ban, CalendarClock, Hand, Square, TriangleAlert, Zap, ZapOff } from "lucide-react";
import type React from "react";
import { BreakableToken, Button, Toggle, Tooltip } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { describeLeftOut } from "@/services/automationFileIo";
import { useAppStore } from "@/store/appStore";
import { LOCAL_PROGRAMS_SETTING_LABEL } from "@/utils/localProcessGate";
import { blockedReasonParts } from "@/utils/runBlocked";
import type { AutomationRunTarget } from "./AutomationRow";
import type { TriggerState } from "./automationRowInfo";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { runToneClass } from "@/utils/automationRunTone";
/** Props of {@link RowLines}. */
export interface RowLinesProps {
  id: string;
  name: string;
  /** The terminals it runs on right now. */
  targets: AutomationRunTarget[];
  /** "Stop all (N)", which heads the terminals' list when there are several (#7548). */
  stopAll?: React.ReactNode;
  /** Why it cannot run. */
  blocked: string | null;
  /** What an import left out of it, until it was saved once. */
  importedInPart: string[];
  /** The step that runs an automation that is not there (files-2), or `null`. */
  missingCalleeStep?: number | null;
  onEdit: () => void;
  /** What starts it, or does not while its triggers are off. */
  triggers: TriggerState | null;
  /** When a schedule runs it next. */
  nextRun: string | null;
  onSetTriggers: (on: boolean) => void;
}

/** Keep a control's clicks and Enter/Space off the row, which acts on them. */
export const keepOffRow = {
  onClick: (e: React.SyntheticEvent) => e.stopPropagation(),
  onDoubleClick: (e: React.SyntheticEvent) => e.stopPropagation(),
  onKeyDown: (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
  },
};

/** The lines under an automation's name (#6026): its state and what starts it, in words. */
export function RowLines({
  id,
  name,
  targets,
  stopAll = null,
  blocked,
  importedInPart,
  missingCalleeStep = null,
  onEdit,
  triggers,
  nextRun,
  onSetTriggers,
}: RowLinesProps) {
  const several = targets.length > 1;
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  // "Turn it on." is a link to the switch, as the row's other actions (#6492).
  const reason = blocked === null ? null : blockedReasonParts(blocked);
  return (
    <>
      {targets.length > 0 && stopAll ? (
        <div
          className="automation-item__line automation-item__line--targets-head"
          data-testid={`automation-targets-head-${id}`}
          {...keepOffRow}
        >
          <span className="automation-item__line-text">
            {tf("automation.running.onTerminals", { count: targets.length })}
          </span>
          {stopAll}
        </div>
      ) : null}
      {targets.length > 0 && (
        <ul
          className="automation-item__targets"
          aria-label="Running terminals"
          data-testid={`automation-targets-${id}`}
        >
          {targets.map((target) => (
            <li
              key={target.key}
              className={`automation-item__line automation-item__line--target${
                target.waiting ? ` automation-item__line--waiting ${runToneClass("waiting")}` : ""
              }`}
              data-testid={`automation-target-${target.key}`}
              {...keepOffRow}
            >
              {target.waiting && <Hand size={ICON_SIZE.xs} aria-hidden="true" />}
              <button
                type="button"
                className="automation-item__where"
                aria-label={`${target.progress}. ${tf("automation.running.show", { tab: target.label })}`}
                onClick={target.onShow}
                data-testid={`automation-target-show-${target.key}`}
              >
                <BreakableToken text={target.progress} />
              </button>
              {several && (
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  aria-label={tf("automation.stop.target", { target: target.label })}
                  data-testid={`automation-target-stop-${target.key}`}
                  icon={<Square size={ICON_SIZE.xs} fill="currentColor" />}
                  onClick={target.onStop}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {blocked !== null && (
        <div
          className={`automation-item__line automation-item__line--blocked ${runToneClass("blocked")}`}
          data-testid={`automation-blocked-reason-${id}`}
        >
          <Ban size={ICON_SIZE.xs} aria-hidden="true" />
          <span className="automation-item__line-text">
            <BreakableToken text={reason?.text ?? blocked} />
            {reason?.action ? (
              <>
                {" "}
                <button
                  type="button"
                  className="automation-item__link"
                  aria-label={tf("automation.blocked.turnOnLabel", {
                    setting: LOCAL_PROGRAMS_SETTING_LABEL,
                  })}
                  {...keepOffRow}
                  onClick={(e) => {
                    // The row acts on clicks: this one is the link's alone.
                    e.stopPropagation();
                    openSettingsTab({ category: "local-programs" });
                  }}
                  data-testid={`automation-blocked-turn-on-${id}`}
                >
                  {reason.action}
                </button>
              </>
            ) : null}
          </span>
        </div>
      )}
      {importedInPart.length > 0 && (
        <div
          className="automation-item__line automation-item__line--warning"
          data-testid={`automation-imported-part-${id}`}
          {...keepOffRow}
        >
          <TriangleAlert size={ICON_SIZE.xs} aria-hidden="true" />
          <span className="automation-item__line-text">
            {tf("automation.importedInPart", { parts: describeLeftOut(importedInPart) })}{" "}
            <button
              type="button"
              className="automation-item__link"
              onClick={onEdit}
              data-testid={`automation-imported-check-${id}`}
            >
              {t("automation.importedCheck")}
            </button>
          </span>
        </div>
      )}
      {missingCalleeStep !== null && (
        <div
          className="automation-item__line automation-item__line--warning"
          data-testid={`automation-missing-callee-${id}`}
          {...keepOffRow}
        >
          <TriangleAlert size={ICON_SIZE.xs} aria-hidden="true" />
          <span className="automation-item__line-text">
            {tf("automation.missingCallee", { step: String(missingCalleeStep) })}{" "}
            <button
              type="button"
              className="automation-item__link"
              onClick={onEdit}
              data-testid={`automation-missing-callee-edit-${id}`}
            >
              {t("automation.missingCalleeChoose")}
            </button>
          </span>
        </div>
      )}
      {triggers !== null && (
        <div
          className={
            triggers.effective
              ? "automation-item__line automation-item__line--on"
              : triggers.on
                ? "automation-item__line automation-item__line--warning"
                : "automation-item__line"
          }
        >
          {triggers.effective ? (
            <Zap size={ICON_SIZE.xs} aria-hidden="true" />
          ) : triggers.blocked && triggers.on ? (
            // On, but they cannot start it: a warning, not a switch that is off (#6492).
            <TriangleAlert
              size={ICON_SIZE.xs}
              aria-hidden="true"
              data-testid={`automation-armed-warning-${id}`}
            />
          ) : (
            <ZapOff size={ICON_SIZE.xs} aria-hidden="true" />
          )}
          {triggers.triggersLength === undefined ? (
            <span
              className="automation-item__line-text"
              data-testid={`automation-armed-${id}`}
              data-armed={triggers.on ? "true" : "false"}
            >
              <BreakableToken text={triggers.text} />
            </span>
          ) : (
            // The head and the triggers, as prose that wraps between words where
            // the row is narrow, never cut (#6431); a hotkey stays whole.
            // The whole line is also its tooltip.
            <Tooltip content={triggers.text} side="top">
              <span
                className="automation-item__line-text automation-item__line-text--one-line"
                data-testid={`automation-armed-${id}`}
                data-armed={triggers.on ? "true" : "false"}
              >
                {/* While they are on, the bolt says "Triggers on": the label is for
                    screen readers and the tooltip, and the line shows what starts
                    it (#6327, rows-2). Off keeps it: the line then says what no
                    longer starts it. */}
                <span
                  className={
                    triggers.on && !triggers.blocked
                      ? "automation-item__triggers-head ui-visually-hidden"
                      : "automation-item__triggers-head"
                  }
                  data-testid={`automation-armed-head-${id}`}
                >
                  {triggers.text.slice(0, triggers.text.length - triggers.triggersLength)}
                </span>
                <span className="automation-item__triggers-list">
                  {triggers.text.slice(triggers.text.length - triggers.triggersLength)}
                </span>
              </span>
            </Tooltip>
          )}
          {/* The span is the tooltip's anchor: Toggle forwards no ref. */}
          {/* It cannot run: the switch keeps its state and its usual colour, so
              it never reads as disabled; the line's warning mark says that the
              triggers cannot start it (#6448, #6492). */}
          {/* The tooltip leads with the state the switch shows, since the row
              line hides "Triggers on" (automation-1, #7524). */}
          <Tooltip
            content={`${t(
              triggers.on ? "automation.triggers.onState" : "automation.triggers.offState"
            )}. ${t(
              triggers.blocked
                ? "automation.triggers.blockedHint"
                : "automation.triggers.switchHint"
            )}`}
            side="top"
          >
            <span
              className="automation-item__arm-toggle"
              data-blocked={triggers.blocked ? "true" : undefined}
              data-testid={`automation-arm-toggle-wrap-${id}`}
              {...keepOffRow}
            >
              <Toggle
                checked={triggers.on}
                onCheckedChange={onSetTriggers}
                aria-label={tf(
                  triggers.on ? "automation.triggers.toggleOff" : "automation.triggers.toggleOn",
                  { name }
                )}
                data-testid={`automation-arm-toggle-${id}`}
              />
            </span>
          </Tooltip>
        </div>
      )}
      {nextRun !== null && (
        <div className="automation-item__line" data-testid={`automation-next-run-${id}`}>
          <CalendarClock size={ICON_SIZE.xs} aria-hidden="true" />
          <span className="automation-item__line-text">
            <BreakableToken text={nextRun} />
          </span>
        </div>
      )}
    </>
  );
}
