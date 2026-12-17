import { Hand, ListVideo } from "lucide-react";
import { Tooltip } from "@/components/ui";
import { runningAutomationLabel, type RunningAutomationInfo } from "@/utils/automationTabBadge";
import { runToneClass } from "@/utils/automationRunTone";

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
 * automation and its progress, and a click stops the run on this terminal
 * only. Not a nested button (a focusable control inside `role="tab"` is
 * invalid): a labelled image, clickable with the pointer; keyboard
 * users stop it through the tab's context menu ("Stop automation").
 */
export function TabAutomationBadge({ tabId, info, onStop }: TabAutomationBadgeProps) {
  const label = runningAutomationLabel(info);
  return (
    <Tooltip content={onStop ? `${label}. Click to stop it here.` : label} side="bottom">
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- a pointer shortcut on a labelled image inside role="tab" (no nested control); keyboard users use the tab's context menu (Stop automation) */}
      <span
        className={`tab__automation-badge ${runToneClass(info.waiting ? "waiting" : "running")}`}
        role="img"
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation();
          onStop?.();
        }}
        data-testid={`tab-automation-badge-${tabId}`}
      >
        {info.waiting ? (
          <Hand size={ICON_SIZE.xs} aria-hidden />
        ) : (
          <ListVideo size={ICON_SIZE.xs} aria-hidden />
        )}
        <span className="tab__automation-progress" aria-hidden>
          {info.waiting ? "waits" : info.progress}
        </span>
      </span>
    </Tooltip>
  );
}
