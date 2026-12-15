import { useEffect, useMemo, useState } from "react";
import { connectedSessionTab } from "@/store/restoredRemoteEditor";
import { currentSessionView, onSessionView } from "@/store/sessionBridge";
import type { TabContent } from "@/types/terminal";
import type { TransferRemoteOption } from "@/utils/transferViewRemotes";

/**
 * Pairing a restored transfer view again (#7071).
 *
 * A transfer view is saved with its remote pane's saved connection, never its
 * session. After a restart that session does not exist yet, so the view comes
 * back waiting for the connection (`waitingFor`). The restored terminal of
 * that connection connects on its own, a restored file browser connects when
 * it is shown (#7057), or the user connects from the pane; nothing here opens
 * a connection. Returns the tab to pair with once a session of the connection
 * is connected and can back the pane, else `null`.
 */
export function useRestoredTransferRemote(
  waitingFor: string | null,
  options: readonly TransferRemoteOption[],
  tabContent: Readonly<Record<string, TabContent>>
): string | null {
  const [sessions, setSessions] = useState(currentSessionView);

  useEffect(() => {
    if (!waitingFor) return;
    setSessions(currentSessionView());
    return onSessionView((next) => setSessions(next));
  }, [waitingFor]);

  return useMemo(() => {
    if (!waitingFor) return null;
    const candidates = options.flatMap((o) => (tabContent[o.tabId] ? [tabContent[o.tabId]] : []));
    return connectedSessionTab(waitingFor, candidates, sessions)?.id ?? null;
  }, [waitingFor, options, tabContent, sessions]);
}
