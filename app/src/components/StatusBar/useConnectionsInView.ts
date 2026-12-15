import { useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { collectLiveTabs, getComposedLayout } from "@/store/layoutHelpers";
import type { PersistentSessionEntry } from "@/types/connection";
import { persistentConnectionsInView } from "./sessionsInView";

/**
 * {@link persistentConnectionsInView} over this window's layout, zoom and the
 * session-ownership map (#7558): the persistent connections with a tab in view.
 */
export function useConnectionsInView(
  persistentSessions: Readonly<Record<string, PersistentSessionEntry>>
): ReadonlySet<string> {
  const sessions = useMemo(() => Object.values(persistentSessions), [persistentSessions]);
  // A sorted, joined string, so the selector stays stable while the answer does.
  const key = useAppStore((s) =>
    [
      ...persistentConnectionsInView({
        rootPanel: getComposedLayout(s).rootPanel,
        zoomedTabId: s.zoomedTabId,
        sessionOwners: s.sessionOwners,
        windowLabel: s.windowLabel,
        windowTabs: collectLiveTabs(s),
        sessions,
      }),
    ]
      .sort()
      .join("\n")
  );
  return useMemo(() => new Set(key ? key.split("\n") : []), [key]);
}
