import { useId, useMemo } from "react";
import { HardDrive } from "lucide-react";
import { Button, TruncatedText } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useGuardedConnect } from "@/hooks/useGuardedConnect";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { SavedConnection } from "@/types/connection";
import { ConnectionIcon } from "@/utils/connectionIcons";
import {
  EMPTY_STATE_CONNECTION_LIMIT,
  browseFilesOf,
  fileCapableConnections,
  openTabOfConnection,
} from "@/utils/connectionFileActions";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";
import { pickRecentConnections } from "@/utils/recentConnections";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import "./FileBrowserEmptyActions.css";

/**
 * What the File browser offers while nothing is open (#7099): a new
 * terminal, browsing this computer without a shell, and up to three saved
 * connections that browse files, most recently used first. A connection row
 * connects (asking first for plain FTP) and the browser follows its tab.
 */
export function FileBrowserEmptyActions() {
  const addLocalShellTab = useAppStore((s) => s.addLocalShellTab);
  const setFileBrowserMode = useAppStore((s) => s.setFileBrowserMode);
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  const sessionHistory = useAppStore((s) => s.sessionHistory);
  const { connections } = useProjectedConnections();
  const fileBrowserEnabled = useProjectedSettings().fileBrowserEnabled;
  const { connect, dialog } = useGuardedConnect();
  const labelId = useId();

  const shown = useMemo(
    () =>
      pickRecentConnections(
        fileCapableConnections(connections, connectionTypes, fileBrowserEnabled),
        sessionHistory,
        EMPTY_STATE_CONNECTION_LIMIT
      ),
    [connections, connectionTypes, fileBrowserEnabled, sessionHistory]
  );
  const names = shown.connections.map((c) => c.name);

  const browse = (connection: SavedConnection) =>
    browseFilesOf(openTabOfConnection(connection.id), (then) => void connect(connection, then));

  return (
    <div className="file-browser-empty-actions">
      <div className="file-browser-empty-actions__buttons">
        <Button
          variant="primary"
          size="sm"
          icon={<FIRST_STEP_ACTIONS.newTerminal.icon size={ICON_SIZE.sm} />}
          onClick={() => void addLocalShellTab()}
          data-testid="file-browser-placeholder-new-terminal"
        >
          {FIRST_STEP_ACTIONS.newTerminal.label}
        </Button>
        {/* The local disk without opening a shell; a tab, once active, takes over. */}
        <Button
          variant="secondary"
          size="sm"
          icon={<HardDrive size={ICON_SIZE.sm} />}
          onClick={() => setFileBrowserMode("local")}
          data-testid="file-browser-placeholder-browse-local"
        >
          Browse this computer
        </Button>
      </div>
      {shown.connections.length > 0 && (
        <div
          className="file-browser-empty-actions__connections"
          role="group"
          aria-labelledby={labelId}
          data-testid="file-browser-placeholder-connections"
        >
          <p id={labelId} className="file-browser-empty-actions__label">
            {shown.fromHistory ? "Recent connections" : "Browse a saved connection"}
          </p>
          {shown.connections.map((connection) => (
            <Button
              key={connection.id}
              variant="ghost"
              size="sm"
              fullWidth
              className="file-browser-empty-actions__connection"
              icon={
                <ConnectionIcon
                  config={connection.config}
                  customIcon={connection.icon}
                  iconColor={connection.iconColor}
                  iconEmoji={connection.iconEmoji}
                  size={ICON_SIZE.sm}
                />
              }
              aria-label={`Browse files on ${connection.name}`}
              onClick={() => browse(connection)}
              data-testid={`file-browser-placeholder-connection-${connection.id}`}
            >
              <TruncatedText keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS} siblings={names}>
                {connection.name}
              </TruncatedText>
            </Button>
          ))}
        </div>
      )}
      {dialog}
    </div>
  );
}
