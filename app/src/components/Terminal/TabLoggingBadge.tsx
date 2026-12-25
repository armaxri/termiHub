import { ScrollText } from "lucide-react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { quoteName } from "@/utils/joinWords";
import { transcriptName, type SessionLogInfo } from "@/store/sessionLoggingState";
import { TabStopBadge } from "./TabStopBadge";

/** Props of {@link TabLoggingBadge}. */
export interface TabLoggingBadgeProps {
  tabId: string;
  /** The tab's transcript; `null` while its file is not known yet. */
  transcript: SessionLogInfo | null;
  onStop?: () => void;
}

/**
 * Marks a tab whose output is logged to a file (#8817), active or not, so a
 * terminal writing everything it prints (secrets included) to disk is never
 * unmarked. Same look and behaviour as the recording badge: the shared
 * {@link TabStopBadge}. A transcript that can no longer be written turns it
 * to the error tone and names the reason.
 */
export function TabLoggingBadge({ tabId, transcript, onStop }: TabLoggingBadgeProps) {
  const failing = transcript?.writeError;
  const file = transcript ? ` to ${quoteName(transcriptName(transcript.path))}` : "";
  const label = failing
    ? `Logging this session's output, but writing${file} fails: ${failing}`
    : `Logging this session's output${file}`;
  return (
    <TabStopBadge
      label={label}
      tooltip={`${label}. Click to stop.`}
      icon={<ScrollText size={ICON_SIZE.xs} aria-hidden="true" />}
      className={`tab__logging-badge${failing ? " tab__logging-badge--failing" : ""}`}
      testId={`tab-logging-badge-${tabId}`}
      onStop={onStop}
    />
  );
}
