import { Button } from "@/components/ui";
import type { AgentHostSessionInfo } from "@/services/api";
import { waitingForCount, waitingForDetail } from "./useStopSessionsAndUpdate";

/** Props for {@link WaitsForLine}. */
export interface WaitsForLineProps {
  agentId: string;
  /** The agent's host sessions with who holds each, or `null` while unknown. */
  hostSessions: readonly AgentHostSessionInfo[] | null;
  /** The agent's own count, used while the sessions are not listed. */
  activeSessions: number;
  /** Open Running sessions…; without it the count is plain text. */
  onShowRunningSessions?: () => void;
  /** Whether Tab reaches its link: not under the agent's tree row (#9377). Default `true`. */
  tabbable?: boolean;
}

/**
 * What {@link WaitsForLine} says, as one sentence: "Waits for 2 sessions (1
 * unattached, 1 in another termiHub)." Empty while it waits for none. Its
 * agent row says it with the update strip (#9377).
 */
export function waitsForText(
  hostSessions: readonly AgentHostSessionInfo[] | null,
  activeSessions: number
): string {
  const count = hostSessions?.length ?? activeSessions;
  if (count <= 0) return "";
  const detail = hostSessions ? waitingForDetail(hostSessions) : "";
  return `Waits for ${waitingForCount(count)}${detail ? ` (${detail})` : ""}.`;
}

/**
 * What a waiting update waits for (#7883): "Waits for 2 sessions (1
 * unattached, 1 in another termiHub)." The count opens Running sessions…,
 * where each can be opened, taken over or stopped. Nothing while it waits for
 * none.
 */
export function WaitsForLine({
  agentId,
  hostSessions,
  activeSessions,
  onShowRunningSessions,
  tabbable = true,
}: WaitsForLineProps) {
  const count = hostSessions?.length ?? activeSessions;
  if (count <= 0) return null;
  const detail = hostSessions ? waitingForDetail(hostSessions) : "";
  return (
    <span
      className="agent-update-banner__note"
      data-testid={`agent-update-banner-waits-for-${agentId}`}
    >
      Waits for{" "}
      {onShowRunningSessions ? (
        <Button
          variant="link"
          size="sm"
          className="agent-update-banner__link"
          onClick={onShowRunningSessions}
          tabIndex={tabbable ? undefined : -1}
          data-testid={`agent-update-banner-waits-for-link-${agentId}`}
        >
          {waitingForCount(count)}
        </Button>
      ) : (
        waitingForCount(count)
      )}
      {detail ? ` (${detail})` : ""}.
    </span>
  );
}
