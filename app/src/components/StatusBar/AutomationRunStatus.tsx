import { Fragment } from "react";
import { MenuItem, MenuLabel, MenuSeparator, StopIcon } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { AutomationRunTarget } from "@/components/AutomationSidebar/AutomationRow";
import { howFar } from "@/components/AutomationSidebar/AutomationRowMenu";
import {
  showAutomationsView,
  showRunOutputInSidebar,
} from "@/components/AutomationSidebar/automationSections";
import { useRunningAutomations } from "@/components/AutomationSidebar/useRunningAutomations";
import { tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { useProjectedWorkflowRun } from "@/store/useProjectedWorkflowRun";
import { runToneClass } from "@/utils/automationRunTone";
import { countOf } from "@/utils/joinWords";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { StatusBarCount } from "./StatusBarLabel";
import { StatusBarMenu } from "./StatusBarMenu";

/** One running automation and the terminals it runs on. */
export interface RunningAutomationGroup {
  automationId: string;
  name: string;
  targets: readonly AutomationRunTarget[];
}

/** What the Automations chip says. */
export interface AutomationChipModel {
  /** The bar's text, its count first: "1 automation running · step 2 of 3". */
  text: string;
  /** How many runs wait for the user: the chip takes the waiting tone. */
  waiting: number;
}

/**
 * What the Automations chip says about the runs under way (#9552), `null`
 * when nothing runs. Every count names what it counts, as the bar's other
 * counts do (#8756), so its short form keeps the number:
 * - one run: "1 automation running · step 2 of 3" ("… waits for you" while it
 *   waits, "… 40 % typed" for typed keystrokes);
 * - one automation on several terminals: "1 automation running on 3 terminals";
 * - several: "2 automations running", with "· 1 waits for you" when any does.
 *
 * Only runs count. Armed triggers are not runs; if the bar is ever to count
 * them, they get their own part of this model rather than inflating the count.
 */
export function automationChipModel(
  groups: readonly RunningAutomationGroup[]
): AutomationChipModel | null {
  const targets = groups.flatMap((g) => g.targets);
  if (targets.length === 0) return null;
  const waiting = targets.filter((t) => t.waiting).length;
  const running = `${countOf(groups.length, "automation")} running`;
  if (targets.length === 1) return { text: `${running} · ${howFar(targets[0])}`, waiting };
  const where = groups.length === 1 ? ` on ${countOf(targets.length, "terminal")}` : "";
  const waits = waiting > 0 ? ` · ${waiting} ${waiting === 1 ? "waits" : "wait"} for you` : "";
  return { text: `${running}${where}${waits}`, waiting };
}

/** The running automations, each with its name, in the order they run. */
function useRunningAutomationGroups(): RunningAutomationGroup[] {
  const running = useRunningAutomations();
  const automations = useAppStore((s) => s.automations);
  return [...running].map(([automationId, targets]) => ({
    automationId,
    name: automations.find((a) => a.id === automationId)?.name ?? "Automation",
    targets,
  }));
}

/**
 * Whether {@link AutomationRunStatus} draws anything: while any automation
 * runs. The hidden status bar's pill (#9500) asks this, as it asks the
 * Schedules chip, so the chip shows there exactly when it would in the bar.
 */
export function useAutomationRunStatusShown(): boolean {
  return useRunningAutomations().size > 0;
}

/**
 * Status-bar indicator for running automations (#9552), manual, triggered or
 * scheduled alike: a run types into your hosts, so its existence must stay
 * visible once its progress toast is hidden, when it runs on a terminal in
 * another group or window, or while its step runs a program on this computer.
 * In the waiting tone while a run waits for the user.
 *
 * Its menu, the one every status-bar chip uses ({@link StatusBarMenu}), lists
 * each run by automation: "Show <terminal> (step 2 of 3)" and Stop, the
 * entries of the automation's own row menu, plus "Show output" while the run's
 * program prints, and "Show all automations" (the Automations view). With
 * the status bar hidden it shows in the fallback pill (`HiddenStatusBarPill`,
 * #9500). Renders nothing while no automation runs.
 */
export function AutomationRunStatus() {
  const groups = useRunningAutomationGroups();
  const { workflowRunOutput } = useProjectedWorkflowRun();
  const model = automationChipModel(groups);
  if (!model) return null;

  // The run whose program prints right now has no terminal to show (#9552).
  const outputRunId = workflowRunOutput?.status === "running" ? workflowRunOutput.runId : undefined;
  const label = `${model.text}. Click to show or stop it.`;
  const tone = runToneClass(model.waiting > 0 ? "waiting" : "running");

  return (
    <StatusBarMenu
      label={label}
      testId="automation-run-status"
      className={`status-bar__item--with-icon status-bar__item--automation ${tone}`}
      triggerAttributes={{
        "data-run-state": model.waiting > 0 ? "waiting" : "running",
        // A run that waits for the user stays in the bar like any warning.
        "data-status-warning": model.waiting > 0 ? "true" : undefined,
        // The keys of the menu's per-run entries (`…-show-<key>`, `…-stop-<key>`),
        // so a system test reaches a run's entries without knowing its id (#9567).
        "data-run-keys": groups.flatMap((g) => g.targets.map((t) => t.key)).join(" "),
      }}
      menuTestId="automation-run-status-menu"
      width="wide"
      value={
        <StatusBarCount
          icon={<MEANING_ICONS.automation size={ICON_SIZE.xs} aria-hidden />}
          text={model.text}
        />
      }
    >
      {groups.map((group) => (
        <Fragment key={group.automationId}>
          <MenuLabel>{group.name}</MenuLabel>
          {group.targets.map((target) => (
            <Fragment key={target.key}>
              <MenuItem
                onSelect={target.onShow}
                data-testid={`automation-run-status-show-${target.key}`}
              >
                {`${tf("automation.running.show", { tab: target.label })} (${howFar(target)})`}
              </MenuItem>
              {outputRunId !== undefined && outputRunId === target.key && (
                <MenuItem
                  onSelect={showRunOutputInSidebar}
                  data-testid={`automation-run-status-output-${target.key}`}
                >
                  Show output
                </MenuItem>
              )}
              <MenuItem
                icon={<StopIcon size={ICON_SIZE.sm} />}
                onSelect={target.onStop}
                data-testid={`automation-run-status-stop-${target.key}`}
              >
                {group.targets.length > 1
                  ? tf("automation.stop.target", { target: target.label })
                  : "Stop"}
              </MenuItem>
            </Fragment>
          ))}
        </Fragment>
      ))}
      <MenuSeparator />
      <MenuItem onSelect={showAutomationsView} data-testid="automation-run-status-open">
        Show all automations
      </MenuItem>
    </StatusBarMenu>
  );
}
