import { useCallback, useId, useState } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { Button, ContentOverlay } from "@/components/ui";
import type { AgentErrorMeta } from "@/types/terminal";
import type { WorkspaceTabDef } from "@/types/workspace";
import { ConnectionPicker } from "@/components/WorkspaceEditor/ConnectionPicker";
import { findLeafByTab } from "@/utils/panelTree";
import { getLayoutRenderTree } from "@/store/layoutSelectors";
import { deletedConnectionLabel } from "@/utils/deletedConnection";
import { t, tf } from "@/i18n/catalog";
import { quoteName } from "@/utils/joinWords";
import { useActiveWorkspaceSummary } from "@/components/WorkspaceSidebar/activeWorkspace";
import { pickInDeletedConnectionTab } from "./deletedConnectionRepick";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./AgentErrorTab.css";

interface DeletedConnectionTabProps {
  tabId: string;
  meta: AgentErrorMeta & { deletedConnection: NonNullable<AgentErrorMeta["deletedConnection"]> };
  isVisible: boolean;
}

/**
 * Shown in place of a terminal whose saved connection was deleted (#8957). It
 * shares the agent-error placeholder's look: the tab opens nothing and runs no
 * command. "Pick another connection…" opens the workspace layout's connection
 * picker and replaces this tab with the chosen connection; "Close tab" closes it.
 * After a pick, a confirmation offers the same connection for the other
 * placeholders of the deleted connection and Update of the active workspace,
 * which keeps the deleted connection until it is updated (#9001).
 */
export function DeletedConnectionTab({ tabId, meta, isVisible }: DeletedConnectionTabProps) {
  const [picking, setPicking] = useState(false);
  const detailsId = useId();
  const closeTab = useAppStore((s) => s.closeTab);
  const workspace = useActiveWorkspaceSummary();
  const workspaceName = workspace?.name ?? null;
  const connectionRef = meta.deletedConnection.connectionRef;

  const heading = deletedConnectionLabel(connectionRef);

  const handleClose = useCallback(() => {
    const leaf = findLeafByTab(getLayoutRenderTree(), tabId);
    if (leaf) closeTab(tabId, leaf.id);
  }, [closeTab, tabId]);

  const handlePick = useCallback(
    (picked: WorkspaceTabDef) => {
      setPicking(false);
      pickInDeletedConnectionTab({ tabId, connectionRef, picked, workspaceName });
    },
    [tabId, connectionRef, workspaceName]
  );

  return (
    <div
      className={`agent-error-tab${isVisible ? "" : " agent-error-tab--hidden"}`}
      data-testid="deleted-connection-tab"
    >
      <ContentOverlay
        icon={
          <MEANING_ICONS.connectionGone size={ICON_SIZE.hero} className="agent-error-tab__icon" />
        }
        heading={heading}
        announce="assertive"
        announcement={`${heading}. ${meta.error}`}
        describedBy={detailsId}
        autoFocusPrimaryAction={isVisible && !picking}
        actions={
          <div className="agent-error-tab__actions">
            <Button
              variant="primary"
              size="sm"
              onClick={() => setPicking(true)}
              data-testid="deleted-connection-pick-btn"
            >
              {t("workspace.deletedTab.pick")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleClose}
              data-testid="deleted-connection-close-btn"
            >
              {t("connection.action.closeTab")}
            </Button>
          </div>
        }
      >
        <div id={detailsId} className="agent-error-tab__details">
          <div className="agent-error-tab__row">
            <span className="agent-error-tab__label">{t("workspace.deletedTab.connection")}</span>
            <span className="agent-error-tab__value">{meta.definitionName}</span>
          </div>
          <div className="agent-error-tab__row">
            <span className="agent-error-tab__label">{t("workspace.deletedTab.reason")}</span>
            <span
              className="agent-error-tab__value agent-error-tab__value--error"
              data-testid="deleted-connection-reason"
            >
              {meta.error}
            </span>
          </div>
          {workspaceName && (
            <div className="agent-error-tab__row">
              <span className="agent-error-tab__label">{t("workspace.deletedTab.workspace")}</span>
              <span
                className="agent-error-tab__value"
                data-testid="deleted-connection-workspace-note"
              >
                {tf("workspace.deletedTab.keepsRef", { workspace: quoteName(workspaceName) })}
              </span>
            </div>
          )}
        </div>
      </ContentOverlay>
      {picking && <ConnectionPicker onSelect={handlePick} onCancel={() => setPicking(false)} />}
    </div>
  );
}
