import { useEffect, type ReactNode } from "react";
import { useAppStore } from "@/store/appStore";
import { ImportedConnectionPrompt } from "@/components/Terminal/ImportedConnectionPrompt";

interface ConnectOnShowGateProps {
  tabId: string;
  /** Whether the tab is the one shown in its panel (or zoomed). */
  isVisible: boolean;
  /** The tab body that connects when it mounts. */
  children: ReactNode;
}

/**
 * Holds a restored remote-desktop or file-browser tab back until it is shown
 * (#7057): its body — which connects as it mounts — is mounted only once the
 * tab is visible, so a restart opens one session at a time as the user looks
 * at them instead of every saved session at once. A tab held for confirming an
 * imported connection (#4434) shows that confirmation first.
 */
export function ConnectOnShowGate({ tabId, isVisible, children }: ConnectOnShowGateProps) {
  const waiting = useAppStore((s) => s.tabContent[tabId]?.connectOnShow === true);
  const held = useAppStore((s) => s.tabContent[tabId]?.pendingImportedConnection === true);
  const release = useAppStore((s) => s.releaseConnectOnShow);

  useEffect(() => {
    if (waiting && isVisible && !held) void release(tabId);
  }, [waiting, isVisible, held, release, tabId]);

  if (held) return <ImportedConnectionPrompt tabId={tabId} isVisible={isVisible} />;
  if (waiting) return <div className="connect-on-show" data-testid={`connect-on-show-${tabId}`} />;
  return <>{children}</>;
}
