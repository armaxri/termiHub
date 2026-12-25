import { ChevronRight } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { EditMenuItem, MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAutomationEditor } from "@/components/AutomationEditor";
import { failedStepOf } from "./historyFormat";
import { openRunPicker } from "@/services/contextCommands";
import { editStepLabel } from "@/store/slices/automationRunActions";
import { localKeyShortcut } from "@/services/localKeys";
import { collectLiveTabs, getActiveTab, useAppStore } from "@/store/appStore";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { showTerminal } from "@/utils/showTerminal";

/** Props of {@link HistoryDetailsMenuItem}. */
export interface HistoryDetailsMenuItemProps {
  /** The entry's id: a run's or a missed time's. */
  id: string;
  /** Whether its details are shown. */
  expanded: boolean;
  onToggle: (id: string) => void;
}

/** "Show details" / "Hide details": what Enter on a history row does (#7967). */
export function HistoryDetailsMenuItem({ id, expanded, onToggle }: HistoryDetailsMenuItemProps) {
  return (
    <MenuItem
      icon={<ChevronRight size={ICON_SIZE.sm} />}
      shortcut={localKeyShortcut("listRow", "activate")}
      onSelect={() => onToggle(id)}
      data-testid={`automation-history-menu-details-${id}`}
    >
      {expanded ? "Hide details" : "Show details"}
    </MenuItem>
  );
}

/** Props of {@link HistoryRunMenuItems}. */
export interface HistoryRunMenuItemsProps {
  run: AutomationRun;
  expanded: boolean;
  onToggle: (id: string) => void;
}

/**
 * A run's row-menu items before "Remove from history" (#7967): the ways on
 * its details offer, from the row. Show or hide its details; open its
 * automation ("Edit…") and run it again, while the automation exists; show
 * its terminal while that is open and not already in front.
 */
export function HistoryRunMenuItems({ run, expanded, onToggle }: HistoryRunMenuItemsProps) {
  const automation = useAppStore((s) => s.automations.find((a) => a.id === run.automationId));
  const openEditor = useAutomationEditor((s) => s.open);
  const terminalOpen = useAppStore(
    (s) =>
      run.tabId !== undefined &&
      getActiveTab(s)?.id !== run.tabId &&
      collectLiveTabs(s).some((x) => x.id === run.tabId)
  );
  // A failed run's Edit opens the editor on the step that failed (#8295).
  const failedStep = failedStepOf(run, automation);
  return (
    <>
      <HistoryDetailsMenuItem id={run.id} expanded={expanded} onToggle={onToggle} />
      {automation ? (
        <>
          <EditMenuItem
            onSelect={() =>
              openEditor(automation, false, failedStep ? { step: failedStep } : undefined)
            }
            label={failedStep ? `${editStepLabel(failedStep)}…` : undefined}
            testId={`automation-run-menu-edit-${run.id}`}
          />
          <MenuItem
            icon={<MEANING_ICONS.runAgain size={ICON_SIZE.sm} />}
            onSelect={() => openRunPicker(automation.id)}
            data-testid={`automation-run-menu-again-${run.id}`}
          >
            Run again…
          </MenuItem>
        </>
      ) : null}
      {terminalOpen && run.tabId !== undefined ? (
        <MenuItem
          icon={<MEANING_ICONS.terminal size={ICON_SIZE.sm} />}
          onSelect={() => showTerminal(run.tabId ?? "")}
          data-testid={`automation-run-menu-show-${run.id}`}
        >
          Show terminal
        </MenuItem>
      ) : null}
    </>
  );
}
