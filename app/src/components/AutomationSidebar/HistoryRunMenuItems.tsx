import { ChevronRight } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { EditMenuItem, MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { editStepLabel } from "@/store/slices/automationRunActions";
import { localKeyShortcut } from "@/services/localKeys";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { showTerminal } from "@/utils/showTerminal";
import { HistoryRunReconnectMenuItem } from "./HistoryRunReconnect";
import { useHistoryRunWays } from "./useHistoryRunWays";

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
 * its details offer, from the row, in the same order (#9303). Show or hide
 * its details; open its automation ("Edit…") and run it again, while the
 * automation exists, leading with Run again… for a failed run running again
 * can fix; show its terminal while that is open and not already in front;
 * reconnect it when its link dropped the run.
 */
export function HistoryRunMenuItems({ run, expanded, onToggle }: HistoryRunMenuItemsProps) {
  const ways = useHistoryRunWays(run);
  return (
    <>
      <HistoryDetailsMenuItem id={run.id} expanded={expanded} onToggle={onToggle} />
      {ways.automation
        ? ways.ways.map((way) =>
            way === "edit" ? (
              <EditMenuItem
                key={way}
                onSelect={ways.edit}
                label={ways.failedStep ? `${editStepLabel(ways.failedStep)}…` : undefined}
                testId={`automation-run-menu-edit-${run.id}`}
              />
            ) : (
              <MenuItem
                key={way}
                icon={<MEANING_ICONS.runAgain size={ICON_SIZE.sm} />}
                onSelect={ways.again}
                data-testid={`automation-run-menu-again-${run.id}`}
              >
                Run again…
              </MenuItem>
            )
          )
        : null}
      {ways.canShowTerminal && run.tabId !== undefined ? (
        <MenuItem
          icon={<MEANING_ICONS.terminal size={ICON_SIZE.sm} />}
          onSelect={() => showTerminal(run.tabId ?? "")}
          data-testid={`automation-run-menu-show-${run.id}`}
        >
          Show terminal
        </MenuItem>
      ) : null}
      {ways.canReconnect && run.tabId !== undefined ? (
        <HistoryRunReconnectMenuItem runId={run.id} tabId={run.tabId} />
      ) : null}
    </>
  );
}
