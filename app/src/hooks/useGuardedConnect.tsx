import { useCallback, useState, type ReactElement } from "react";
import { ConfirmDialog } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import type { SavedConnection } from "@/types/connection";
import { shouldShowInsecureFtpWarning } from "@/utils/ftpSecurity";
import { useConnectSavedConnection } from "./useConnectSavedConnection";

/** Return value of {@link useGuardedConnect}. */
export interface UseGuardedConnect {
  /**
   * Connect a saved connection, asking first where the sidebar asks.
   * `onOpened` gets the opened tab's id (#7099), also after the warning's
   * "Connect anyway"; it is not called when the user backs out.
   */
  connect: (connection: SavedConnection, onOpened?: (tabId: string) => void) => Promise<void>;
  /** The pre-connect confirmation; render it once next to the trigger. */
  dialog: ReactElement;
}

/** A connect waiting on the insecure-FTP warning. */
interface PendingConnect {
  connection: SavedConnection;
  onOpened?: (tabId: string) => void;
}

/**
 * The sidebar's guarded connect (#7070): a plain-FTP connection that has not
 * been suppressed shows the insecure-connection warning *before* its control
 * connection opens; every other connection connects at once. Shared by the
 * connection list and a restored remote editor's Connect button, so no
 * Connect skips the warning.
 */
export function useGuardedConnect(): UseGuardedConnect {
  const updateConnection = useAppStore((s) => s.updateConnection);
  const { connect: performConnect } = useConnectSavedConnection();
  // Connects waiting on the warning, first shown first: a multi-selection's
  // connect (#8464) may hold several plain-FTP connections, each asked in turn.
  const [queue, setQueue] = useState<readonly PendingConnect[]>([]);
  const pending = queue[0] ?? null;
  const [dontWarn, setDontWarn] = useState(false);

  // Connect, then hand the opened tab on to whoever asked (#7099).
  const connectThen = useCallback(
    async (connection: SavedConnection, onOpened?: (tabId: string) => void) => {
      const result = await performConnect(connection);
      if (result?.status === "opened") onOpened?.(result.tabId);
    },
    [performConnect]
  );

  const connect = useCallback(
    async (connection: SavedConnection, onOpened?: (tabId: string) => void) => {
      if (shouldShowInsecureFtpWarning(connection.config)) {
        // The box starts unticked: confirm and cancel untick it for the next.
        setQueue((q) => [...q, { connection, onOpened }]);
        return;
      }
      await connectThen(connection, onOpened);
    },
    [connectThen]
  );

  // "Connect anyway": optionally persist the per-connection suppression, then
  // connect. `updateConnection` strips any password before persisting.
  const handleConfirm = useCallback(() => {
    if (!pending) return;
    setQueue((q) => q.slice(1));
    setDontWarn(false);
    const { connection, onOpened } = pending;
    if (dontWarn) {
      updateConnection({
        ...connection,
        config: {
          ...connection.config,
          config: { ...connection.config.config, suppressSecurityWarning: true },
        },
      });
    }
    void connectThen(connection, onOpened);
  }, [pending, dontWarn, updateConnection, connectThen]);

  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      title="Insecure connection"
      message={
        <>
          <p>
            Plain FTP transmits your username, password, and all data in cleartext. Anyone on the
            network path can intercept your credentials and files.
          </p>
          <p>Consider using FTPS (FTP over TLS) if the server supports it.</p>
        </>
      }
      confirmLabel="Connect anyway"
      cancelLabel="Cancel"
      confirmVariant="primary"
      dontAskAgain={{
        checked: dontWarn,
        onChange: setDontWarn,
        label: "Don't warn again for this connection",
      }}
      onConfirm={handleConfirm}
      onCancel={() => {
        setQueue((q) => q.slice(1));
        setDontWarn(false);
      }}
      data-testid="insecure-ftp-warning"
    />
  );

  return { connect, dialog };
}
