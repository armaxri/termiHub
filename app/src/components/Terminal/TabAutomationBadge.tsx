import { Hand, ListVideo } from "lucide-react";
import { runningAutomationLabel, type RunningAutomationInfo } from "@/utils/automationTabBadge";
import { runToneClass } from "@/utils/automationRunTone";
import { TabBadgeMenu } from "./TabBadgeMenu";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Props for {@link TabAutomationBadge}. */
export interface TabAutomationBadgeProps {
  /** The tab the badge sits on (for its test id). */
  tabId: string;
  /** The running automation on that tab. */
  info: RunningAutomationInfo;
  /** Stop the automation on this tab. */
  onStop?: () => void;
}

/**
 * The one "running automation" badge on a tab (#5818, slice 5): it names the
 * automation and its progress. Not a nested button (a focusable control inside
 * `role="tab"` is invalid): a labelled image; a click selects the tab and
 * opens a menu whose "Stop automation" stops the run on this terminal only
 * (#9033). Keyboard users stop it through the tab's context menu.
 */
export function TabAutomationBadge({ tabId, info, onStop }: TabAutomationBadgeProps) {
  const label = runningAutomationLabel(info);
  return (
    <TabBadgeMenu
      label={label}
      tooltip={label}
      className={`tab__automation-badge ${runToneClass(info.waiting ? "waiting" : "running")}`}
      testId={`tab-automation-badge-${tabId}`}
      action={onStop ? { label: "Stop automation", danger: true, onSelect: onStop } : undefined}
    >
      {info.waiting ? (
        <Hand size={ICON_SIZE.xs} aria-hidden />
      ) : (
        <ListVideo size={ICON_SIZE.xs} aria-hidden />
      )}
      <span className="tab__automation-progress" aria-hidden>
        {info.waiting ? "waits" : info.progress}
      </span>
    </TabBadgeMenu>
  );
}
