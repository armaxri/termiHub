import { useId, useMemo } from "react";
import { Button, TruncatedText } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import type { SavedConnection } from "@/types/connection";
import { connectionFileActions, EMPTY_STATE_CONNECTION_LIMIT } from "@/utils/connectionFileActions";
import { ConnectionIcon } from "@/utils/connectionIcons";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";
import { pickRecentConnections } from "@/utils/recentConnections";

/**
 * The saved connections the transfer view's remote pane can browse, most
 * recently used first, at most `limit` (the empty pane's
 * {@link EMPTY_STATE_CONNECTION_LIMIT} by default; the remote picker's Saved
 * group lists them all, #9744). The pane's own rule (`transferViewRemotes`):
 * the type browses files, is not this computer, and the connection did not
 * turn its file browser off.
 */
export function useTransferConnectChoices(
  limit: number = EMPTY_STATE_CONNECTION_LIMIT
): SavedConnection[] {
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  const sessionHistory = useAppStore((s) => s.sessionHistory);
  const { connections } = useProjectedConnections();
  return useMemo(
    () =>
      pickRecentConnections(
        connections.filter(
          (c) => connectionFileActions(c.config.type, c.config, connectionTypes, true).transfer
        ),
        sessionHistory,
        limit
      ).connections,
    [connections, connectionTypes, sessionHistory, limit]
  );
}

/** Props of {@link TransferConnectActions}. */
export interface TransferConnectActionsProps {
  /** The connections to offer, from {@link useTransferConnectChoices}. */
  choices: readonly SavedConnection[];
  /** Connect the chosen connection and pair the pane with it. */
  onConnect: (connection: SavedConnection) => void;
}

/**
 * The next step of the transfer view's empty remote pane (#7328): each saved
 * connection it can browse, as a button that connects it. The pane pairs with
 * the connection once it is up, like the File browser's empty state (#7099).
 */
export function TransferConnectActions({ choices, onConnect }: TransferConnectActionsProps) {
  const labelId = useId();
  const names = choices.map((c) => c.name);
  return (
    <div
      className="transfer-view__connect-list"
      role="group"
      aria-labelledby={labelId}
      data-testid="transfer-view-connect-list"
    >
      <p id={labelId} className="transfer-view__connect-label">
        Connect and browse
      </p>
      {choices.map((connection) => (
        <Button
          key={connection.id}
          variant="ghost"
          size="sm"
          fullWidth
          className="transfer-view__connect-choice"
          icon={
            <ConnectionIcon
              config={connection.config}
              customIcon={connection.icon}
              iconColor={connection.iconColor}
              iconEmoji={connection.iconEmoji}
              size={ICON_SIZE.sm}
            />
          }
          aria-label={`Connect and browse ${connection.name}`}
          onClick={() => onConnect(connection)}
          data-testid={`transfer-view-connect-${connection.id}`}
        >
          <TruncatedText keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS} siblings={names}>
            {connection.name}
          </TruncatedText>
        </Button>
      ))}
    </div>
  );
}
