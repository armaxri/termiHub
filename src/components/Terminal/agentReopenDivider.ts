import {
  onSessionView,
  type ProjectedSessionLifecycle,
  type SessionViewListener,
} from "@/store/sessionBridge";
import { reconnectedMarker } from "./dropCopy";

/** How {@link watchAgentInPlaceReopen} subscribes to the session region. */
type SubscribeSessionView = (listener: SessionViewListener) => () => void;

/**
 * Whether a session just came back from a reconnect loop its agent ran itself
 * (#7394): an agent-hosted serial port reopened in place, in the same session.
 * The desktop's own loops write their marker when they re-attach.
 */
export function isAgentInPlaceReopen(
  before: ProjectedSessionLifecycle | undefined,
  next: ProjectedSessionLifecycle | undefined
): boolean {
  return (
    before?.status === "reconnecting" &&
    before.agentReconnect === true &&
    next?.status === "connected"
  );
}

/** The dim "— reconnected hh:mm:ss —" line written at an in-place reopen (#7484). */
export function agentReopenDividerFor(at: Date): string {
  return `\r\n\x1b[90m${reconnectedMarker(at, "serial")}\x1b[0m`;
}

/**
 * Write a divider into a tab when its agent reopens the tab's serial port in
 * place (#7484). The tab keeps its terminal across that reopen (#7394), so
 * nothing marked the gap, and a device echo that starts with a bare CR wrote
 * over the last line, which made the earlier output look lost. The divider is
 * the serial reconnect marker every other reconnect writes; `writeLine` gets it
 * with its leading line break and writes it as a line. Returns the unsubscribe.
 */
export function watchAgentInPlaceReopen(
  tabId: string,
  writeLine: (line: string) => void,
  subscribe: SubscribeSessionView = onSessionView
): () => void {
  return subscribe((next, prev) => {
    if (isAgentInPlaceReopen(prev[tabId], next[tabId])) {
      writeLine(agentReopenDividerFor(new Date()));
    }
  });
}
