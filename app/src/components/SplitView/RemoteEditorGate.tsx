import { useEffect, useState, type ReactNode } from "react";
import { FileX, X } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import {
  connectionsViewLoaded,
  currentConnectionsView,
  onConnectionsView,
} from "@/store/connectionsBridge";
import { currentSessionView, onSessionView } from "@/store/sessionBridge";
import {
  bindRestoredRemoteEditor,
  connectedSessionTab,
  isWaitingRemoteEditor,
} from "@/store/restoredRemoteEditor";
import { useGuardedConnect } from "@/hooks/useGuardedConnect";
import { Button, EmptyState } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { panelIdOfTab } from "@/components/FileEditor/useRemoteEditorLink";
import { displayAddress } from "@/utils/rawPath";

interface RemoteEditorGateProps {
  tabId: string;
  /** The editor that loads the file as it mounts. */
  children: ReactNode;
}

/**
 * Holds a restored remote file's editor tab back until a session of its saved
 * connection is connected (#7070), then binds the tab to that session so the
 * editor loads the file. While waiting it says which connection it waits for
 * and offers to connect it, through the sidebar's guarded connect (the
 * insecure-FTP warning included). Any other editor tab renders straight
 * through. Every state offers Close tab (#8665), and a tab whose saved
 * connection was deleted says it can't reopen instead of waiting forever.
 */
export function RemoteEditorGate({ tabId, children }: RemoteEditorGateProps) {
  const meta = useAppStore((s) => s.tabContent[tabId]?.editorMeta);
  const waiting = isWaitingRemoteEditor(meta);
  const connectionId = waiting ? meta.connectionId : null;
  const [sessions, setSessions] = useState(currentSessionView);
  const closeTab = useAppStore((s) => s.closeTab);
  // The sidebar's guarded connect, so the insecure-FTP warning still shows.
  const { connect, dialog } = useGuardedConnect();
  const sessionId = useAppStore((s) =>
    connectionId
      ? (connectedSessionTab(connectionId, collectLiveTabs(s), sessions)?.sessionId ?? null)
      : null
  );

  useEffect(() => {
    if (!connectionId) return;
    return onSessionView((next) => setSessions(next));
  }, [connectionId]);

  // Re-render when the saved connections arrive or change, so a deleted
  // connection is told apart from one that has not loaded yet.
  const [connections, setConnections] = useState(currentConnectionsView);
  useEffect(() => {
    if (!connectionId) return;
    setConnections(currentConnectionsView());
    return onConnectionsView((next) => setConnections(next));
  }, [connectionId]);

  useEffect(() => {
    if (sessionId) void bindRestoredRemoteEditor(tabId);
  }, [sessionId, tabId]);

  if (!waiting) return <>{children}</>;
  const saved = connections.connections.find((c) => c.id === meta.connectionId);
  // A file below a raw folder (#7824) is shown by its text (#7867).
  const shownPath = displayAddress(meta.filePath);
  const closeButton = (
    <Button
      variant={saved ? "secondary" : "primary"}
      icon={<X size={ICON_SIZE.sm} />}
      onClick={() => {
        const panelId = panelIdOfTab(tabId);
        if (panelId) closeTab(tabId, panelId);
      }}
      data-testid={`remote-editor-close-${tabId}`}
    >
      Close tab
    </Button>
  );
  if (!saved && !sessionId && connectionsViewLoaded()) {
    return (
      <EmptyState
        variant="card"
        icon={<FileX size={ICON_SIZE.xl} aria-hidden="true" />}
        tone="warning"
        title={`${shownPath} can't reopen: its connection was deleted`}
        description="Close the tab, or open the file again from a connection that still exists."
        action={closeButton}
        data-testid={`remote-editor-orphaned-${tabId}`}
      />
    );
  }
  const name = saved?.name ?? "its connection";
  return (
    <>
      <EmptyState
        variant="card"
        loading={!!sessionId}
        title={sessionId ? `Opening ${shownPath}…` : `Waiting for ${name} to connect`}
        description={sessionId ? undefined : `${shownPath} opens once ${name} is connected.`}
        action={
          <>
            {!sessionId && saved && (
              <Button variant="primary" onClick={() => void connect(saved)}>
                Connect
              </Button>
            )}
            {closeButton}
          </>
        }
        data-testid={`remote-editor-waiting-${tabId}`}
      />
      {dialog}
    </>
  );
}
