import { useCallback, useState, type ReactElement } from "react";
import { ConfirmDialog } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import type { SavedConnection } from "@/types/connection";
import { shouldShowInsecureFtpWarning } from "@/utils/ftpSecurity";
import { useConnectSavedConnection } from "./useConnectSavedConnection";

/** Return value of {@link useGuardedConnect}. */
export interface UseGuardedConnect {
  /** Connect a saved connection, asking first where the sidebar asks. */
  connect: (connection: SavedConnection) => Promise<void>;
  /** The pre-connect confirmation; render it once next to the trigger. */
  dialog: ReactElement;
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
  const [pending, setPending] = useState<SavedConnection | null>(null);
  const [dontWarn, setDontWarn] = useState(false);

  const connect = useCallback(
    async (connection: SavedConnection) => {
      if (shouldShowInsecureFtpWarning(connection.config)) {
        setDontWarn(false);
        setPending(connection);
        return;
      }
      await performConnect(connection);
    },
    [performConnect]
  );

  // "Connect anyway": optionally persist the per-connection suppression, then
  // connect. `updateConnection` strips any password before persisting.
  const handleConfirm = useCallback(() => {
    const connection = pending;
    setPending(null);
    if (!connection) return;
    if (dontWarn) {
      updateConnection({
        ...connection,
        config: {
          ...connection.config,
          config: { ...connection.config.config, suppressSecurityWarning: true },
        },
      });
    }
    void performConnect(connection);
  }, [pending, dontWarn, updateConnection, performConnect]);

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
      onCancel={() => setPending(null)}
      data-testid="insecure-ftp-warning"
    />
  );

  return { connect, dialog };
}
