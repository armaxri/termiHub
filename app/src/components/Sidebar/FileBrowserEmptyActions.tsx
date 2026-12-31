import { useId, useMemo } from "react";
import { FolderOpen, HardDrive, Settings } from "lucide-react";
import { Button, TruncatedText, useSidebarFirstStepVariant } from "@/components/ui";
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
import { EDIT_AGENT_LABEL } from "@/utils/agentFeatures";
import { settingAnchor } from "@/components/Settings/settingsAnchors";
import {
  fileBrowserPlaceholderActions,
  type FileBrowserStatusPlaceholder,
} from "./fileBrowserPlaceholder";
import "./FileBrowserEmptyActions.css";

/**
 * What the File browser offers while nothing is open (#7099): a new
 * terminal, browsing this computer without a shell, and up to three saved
 * connections that browse files, most recently used first. A connection row
 * connects (asking first for plain FTP) and the browser follows its tab.
 *
 * New terminal is the first step: primary, or secondary while the window's
 * empty state already shows the one primary on screen (#9989).
 */
export function FileBrowserEmptyActions() {
  const firstStep = useSidebarFirstStepVariant();
  const addLocalShellTab = useAppStore((s) => s.addLocalShellTab);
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
          variant={firstStep}
          size="sm"
          icon={<FIRST_STEP_ACTIONS.newTerminal.icon size={ICON_SIZE.sm} />}
          onClick={() => void addLocalShellTab()}
          data-testid="file-browser-placeholder-new-terminal"
        >
          {FIRST_STEP_ACTIONS.newTerminal.label}
        </Button>
        <BrowseThisComputerButton />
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

/**
 * "Browse this computer" (#7099): the local disk without opening a shell; the
 * active tab takes over again once it changes. The one button behind both the
 * first-use state and every status placeholder (#9875).
 */
function BrowseThisComputerButton() {
  const setFileBrowserMode = useAppStore((s) => s.setFileBrowserMode);
  return (
    <Button
      variant="secondary"
      size="sm"
      icon={<HardDrive size={ICON_SIZE.sm} />}
      onClick={() => setFileBrowserMode("local")}
      data-testid="file-browser-placeholder-browse-local"
    >
      Browse this computer
    </Button>
  );
}

/** Props for {@link FileBrowserStatusActions}. */
export interface FileBrowserStatusActionsProps {
  /** The placeholder the actions belong to. */
  placeholder: FileBrowserStatusPlaceholder;
  /** "Browse remote files" for a remote desktop whose file route is ready (#9288). */
  onBrowseRemoteFiles: () => void;
}

/**
 * The ways on from a File browser status placeholder (#9875): the
 * placeholder's own fix, when it has one, as the primary button (Edit agent,
 * Browse remote files, Turn on in settings), then Browse this computer, in the
 * same button row as the first-use state's.
 */
export function FileBrowserStatusActions({
  placeholder,
  onBrowseRemoteFiles,
}: FileBrowserStatusActionsProps) {
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  return (
    <div className="file-browser-empty-actions">
      <div className="file-browser-empty-actions__buttons">
        {fileBrowserPlaceholderActions(placeholder).map((action) => {
          switch (action) {
            case "edit-agent":
              return placeholder.kind === "agent-disabled" ? (
                <Button
                  key={action}
                  variant="primary"
                  size="sm"
                  onClick={() => openConnectionEditorTab(placeholder.agentId)}
                  data-testid="file-browser-placeholder-edit-agent"
                >
                  {EDIT_AGENT_LABEL}
                </Button>
              ) : null;
            case "browse-remote":
              return (
                <Button
                  key={action}
                  variant="primary"
                  size="sm"
                  icon={<FolderOpen size={ICON_SIZE.sm} />}
                  onClick={onBrowseRemoteFiles}
                  data-testid="file-browser-placeholder-browse-remote"
                >
                  Browse remote files
                </Button>
              );
            case "file-browser-setting":
              return (
                <Button
                  key={action}
                  variant="primary"
                  size="sm"
                  icon={<Settings size={ICON_SIZE.sm} />}
                  onClick={() =>
                    openSettingsTab({
                      category: "connection-defaults",
                      section: settingAnchor("fileBrowser"),
                    })
                  }
                  data-testid="file-browser-placeholder-file-browser-setting"
                >
                  Turn on in settings
                </Button>
              );
            case "browse-local":
              return <BrowseThisComputerButton key={action} />;
          }
        })}
      </div>
    </div>
  );
}
