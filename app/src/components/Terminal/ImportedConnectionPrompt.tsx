import { useCallback } from "react";
import { ShieldAlert } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { BreakableToken, Button, ContentOverlay } from "@/components/ui";
import { runsByItself } from "@/services/savedConnectionTrust";
import { describeImportedConnection } from "@/services/workspaceImportTrust";
import { ConnectionTypeIcon } from "@/utils/connectionIcons";
import { panelIdOfTab } from "@/components/FileEditor/useRemoteEditorLink";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { ConnectFailureActions } from "./ConnectFailure";
import "./ImportedTabConfirmation.css";

interface ImportedConnectionPromptProps {
  tabId: string;
  isVisible: boolean;
}

/** Test ids of the prompt's Edit connection and Close tab actions (#8466). */
const ACTION_TEST_IDS = {
  retry: "imported-connection-retry-btn",
  edit: "imported-connection-edit-btn",
  close: "imported-connection-close-btn",
};

/**
 * Shown in place of a terminal whose imported inline connection config is not
 * yet confirmed on this machine (#4434), or whose saved connection changed
 * elsewhere since it was confirmed here (#6065). The tab has not connected:
 * nothing has been started.
 *
 * Three actions, as on a terminal's failure screen (#8466): "Confirm and
 * connect" remembers this exact config on this machine and lets the tab
 * connect; "Edit connection" opens it in the editor; "Close tab" backs out.
 * Neither of the last two connects or confirms anything.
 */
export function ImportedConnectionPrompt({ tabId, isVisible }: ImportedConnectionPromptProps) {
  const tab = useAppStore((s) => s.tabContent[tabId]);
  const confirmConnection = useAppStore((s) => s.confirmImportedTabConnection);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const closeTab = useAppStore((s) => s.closeTab);
  const type = describeImportedConnection(tab?.config).type;
  // The registered display name (a plugin type's too), else the built-in label.
  const registeredName = useAppStore(
    (s) => s.connectionTypes.find((t) => t.typeId === type)?.displayName
  );
  const connectionId = tab?.connectionId;

  const handleEdit = useCallback(() => {
    if (!tab) return;
    // A saved connection opens its own editor; an imported inline config opens
    // a new connection's editor filled with it. Neither connects.
    if (connectionId) openConnectionEditorTab(connectionId);
    else openConnectionEditorTab("new", undefined, undefined, tab.config);
  }, [tab, connectionId, openConnectionEditorTab]);

  const handleClose = useCallback(() => {
    const panelId = panelIdOfTab(tabId);
    if (panelId) closeTab(tabId, panelId);
  }, [tabId, closeTab]);

  if (!tab) return null;
  const summary = describeImportedConnection(tab.config);
  // A saved connection changed elsewhere since it was confirmed here (#6065).
  const changed = tab.pendingConnectionChanged === true;
  const runs = changed ? runsByItself(tab.config) : [];

  const handleConfirm = async () => {
    await confirmConnection(tabId);
  };

  return (
    <div
      className={`imported-tab-confirm${isVisible ? "" : " imported-tab-confirm--hidden"}`}
      data-testid="imported-connection-prompt"
    >
      <ContentOverlay
        icon={<ShieldAlert size={ICON_SIZE.hero} className="imported-tab-confirm__icon" />}
        heading={
          changed ? "Changed connection not yet confirmed" : "Imported connection not yet confirmed"
        }
        subheading={
          changed
            ? "This connection was changed elsewhere (a restore, an import or a synced file) since it was confirmed on this machine. It has not connected."
            : summary.spawnsLocalProcess
              ? "This tab came from an imported workspace and starts a program on this machine. It has not been opened."
              : "This tab came from an imported workspace. It has not connected."
        }
        actions={
          <>
            <Button
              variant="primary"
              size="sm"
              onClick={handleConfirm}
              data-testid="imported-connection-confirm-btn"
            >
              Confirm and connect
            </Button>
            <ConnectFailureActions
              onEdit={handleEdit}
              onClose={handleClose}
              testIds={ACTION_TEST_IDS}
            />
          </>
        }
      >
        <dl className="imported-tab-confirm__details">
          <div className="imported-tab-confirm__row">
            <dt>Type</dt>
            <dd data-testid="imported-connection-type" className="imported-tab-confirm__type">
              <ConnectionTypeIcon type={summary.type} size={ICON_SIZE.sm} aria-hidden />
              {registeredName ?? summary.typeLabel}
            </dd>
          </div>
          {summary.target && (
            <div className="imported-tab-confirm__row">
              <dt>Opens</dt>
              <dd>
                <BreakableToken text={summary.target} data-testid="imported-connection-target" />
              </dd>
            </div>
          )}
          {runs.map((row) => (
            <div className="imported-tab-confirm__row" key={row.text}>
              <dt>{row.label}</dt>
              <dd data-testid="imported-connection-runs">
                {row.command !== undefined ? (
                  <>
                    <code className="imported-tab-confirm__command">
                      <BreakableToken text={row.command} />
                    </code>
                    <span className="imported-tab-confirm__hint">{row.when}</span>
                  </>
                ) : (
                  row.text
                )}
              </dd>
            </div>
          ))}
          {!changed && summary.embeddedCommand && (
            <div className="imported-tab-confirm__row">
              <dt>Runs</dt>
              <dd>
                <code
                  className="imported-tab-confirm__command"
                  data-testid="imported-connection-embedded-command"
                >
                  <BreakableToken text={summary.embeddedCommand} />
                </code>
                <span className="imported-tab-confirm__hint">once connected</span>
              </dd>
            </div>
          )}
          {tab.pendingImportedCommand && (
            <div className="imported-tab-confirm__row">
              <dt>Then</dt>
              <dd>
                <code className="imported-tab-confirm__command">
                  <BreakableToken text={tab.pendingImportedCommand} />
                </code>
                <span className="imported-tab-confirm__hint">(asks again once connected)</span>
              </dd>
            </div>
          )}
        </dl>
      </ContentOverlay>
    </div>
  );
}
