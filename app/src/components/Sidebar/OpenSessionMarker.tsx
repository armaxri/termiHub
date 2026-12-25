import { tf } from "@/i18n/catalog";
import type { TabStatus } from "@/utils/tabStatus";
import { TabStatusMark } from "@/components/Terminal/TabStatusMark";
import { STATUS_LABELS } from "@/components/Terminal/tabStatusIcons";

/** Props of {@link OpenSessionMarker}. */
export interface OpenSessionMarkerProps {
  /** The agent's session id of the row. */
  sessionId: string;
  /** The status mark the session's tab shows. */
  status: TabStatus;
  /**
   * The tab mark's name when its status word would not say it (#8641), as
   * the tab names it ("Reconnecting", "Restoring session"). `undefined`
   * keeps the status's word.
   */
  label?: string;
}

/**
 * The mark on an "Active sessions" row whose session a live tab shows
 * (#5960): the tab's own status mark (#7498), so a tab spinning while it
 * waits for a device spins on its row too, and its tooltip says the state and
 * that the session is open in a tab. A session whose tab is disconnected is
 * not active: it lists under "Session ended" with a status dot and the word
 * instead (#7452, #7484).
 */
export function OpenSessionMarker({ sessionId, status, label }: OpenSessionMarkerProps) {
  return (
    <TabStatusMark
      status={status}
      label={tf("agent.session.inTabState", { state: label ?? STATUS_LABELS[status] })}
      testId={`agent-session-open-${sessionId}`}
      className="agent-node__session-mark"
    />
  );
}
