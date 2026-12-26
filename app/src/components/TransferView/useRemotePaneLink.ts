import { useEffect, useRef } from "react";

import { sessionLinkChangesUnavailable } from "@/components/SessionLink/sessionLinkNotice";
import type { RemoteLink } from "@/components/FileEditor/remoteEditorSafety";
import { useLinkWaitingTransfers } from "@/hooks/useLinkWaitingTransfers";
import { useSessionLink } from "@/hooks/useSessionLink";
import type { TransferEntry } from "@/types/transfer";
import type { TabContent } from "@/types/terminal";
import { readConfigString } from "@/utils/connectionConfigFields";

/** The remote pane's session link, as the pane shows it (#8938). */
export interface RemotePaneLink {
  /** The live link state of the remote tab's session. */
  link: RemoteLink;
  /** The host the session reaches, named in the lost-link line. */
  host: string | null;
  /** Reconnect the session; `null` while there is nothing to reconnect. */
  reconnect: (() => void) | null;
  /** Start a new shell when the session is lost for good (#8996); else `null`. */
  startNewShell: (() => void) | null;
  /**
   * Why changes into the remote pane and copies across are unavailable right
   * now, or `null` while the link is up.
   */
  changesUnavailable: string | null;
  /** The session's transfers that wait for its connection (#9131), named in the line. */
  waitingTransfers: readonly TransferEntry[];
}

/**
 * The link of the session behind the transfer view's remote pane (#8938), read
 * from the owning tab with the shared {@link useSessionLink}, like the sidebar
 * file browser (#8930) and the remote editor: while it is down or reconnecting
 * the pane says so with Reconnect and its changes are off. Once the link is
 * back, `relist` runs, so the last known listing gives way to the live one.
 */
export function useRemotePaneLink(
  remoteTab: TabContent | null,
  relist: () => void
): RemotePaneLink {
  const { link, reconnect, lost, startNewShell } = useSessionLink(remoteTab?.id ?? null);
  const host = remoteTab
    ? readConfigString(remoteTab.config, "host")?.trim() || remoteTab.title
    : null;
  const waitingTransfers = useLinkWaitingTransfers(remoteTab?.sessionId ?? null);
  const previous = useRef(link);
  useEffect(() => {
    const wasDown = previous.current !== "up";
    previous.current = link;
    if (wasDown && link === "up") relist();
  }, [link, relist]);
  return {
    link,
    host,
    reconnect,
    startNewShell,
    changesUnavailable: link === "up" ? null : sessionLinkChangesUnavailable(link, host, lost),
    waitingTransfers,
  };
}
