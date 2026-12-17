import { useEffect, useState, type ReactNode } from "react";
import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { currentSessionView, onSessionView } from "@/store/sessionBridge";
import {
  bindRestoredRemoteEditor,
  connectedSessionTab,
  isWaitingRemoteEditor,
} from "@/store/restoredRemoteEditor";
import { useGuardedConnect } from "@/hooks/useGuardedConnect";
import { Button, EmptyState } from "@/components/ui";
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
 * through.
 */
export function RemoteEditorGate({ tabId, children }: RemoteEditorGateProps) {
  const meta = useAppStore((s) => s.tabContent[tabId]?.editorMeta);
  const waiting = isWaitingRemoteEditor(meta);
  const connectionId = waiting ? meta.connectionId : null;
  const [sessions, setSessions] = useState(currentSessionView);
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

  useEffect(() => {
    if (sessionId) void bindRestoredRemoteEditor(tabId);
  }, [sessionId, tabId]);

  if (!waiting) return <>{children}</>;
  const saved = currentConnectionsView().connections.find((c) => c.id === meta.connectionId);
  const name = saved?.name ?? "its connection";
  // A file below a raw folder (#7824) is shown by its text (#7867).
  const shownPath = displayAddress(meta.filePath);
  return (
    <>
      <EmptyState
        variant="card"
        loading={!!sessionId}
        title={sessionId ? `Opening ${shownPath}…` : `Waiting for ${name} to connect`}
        description={sessionId ? undefined : `${shownPath} opens once ${name} is connected.`}
        action={
          !sessionId && saved ? (
            <Button variant="primary" onClick={() => void connect(saved)}>
              Connect
            </Button>
          ) : undefined
        }
        data-testid={`remote-editor-waiting-${tabId}`}
      />
      {dialog}
    </>
  );
}
