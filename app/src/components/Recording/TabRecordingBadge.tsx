import { CircleDot } from "lucide-react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { TabStopBadge } from "@/components/Terminal/TabStopBadge";
import "./Recording.css";

/** Props of {@link TabRecordingBadge}. */
export interface TabRecordingBadgeProps {
  tabId: string;
  onStop?: () => void;
}

/**
 * Marks the tab whose input is recorded (#5818, slice 8). Like the running
 * automation's badge: a labelled image inside the tab; a click selects the tab
 * and opens a menu with "Stop recording" (#9033). The keyboard stops it in the
 * toolbar, the sidebar or the tab's menu.
 * Drawn by the shared {@link TabStopBadge}, as the logging mark is (#8817).
 */
export function TabRecordingBadge({ tabId, onStop }: TabRecordingBadgeProps) {
  return (
    <TabStopBadge
      label="Recording what you type here"
      stopLabel="Stop recording"
      icon={<CircleDot size={ICON_SIZE.xs} aria-hidden="true" />}
      className="tab__recording-badge"
      testId={`tab-recording-badge-${tabId}`}
      onStop={onStop}
    />
  );
}
