import {
  ArrowUpCircle,
  FolderPlus,
  MoreHorizontal,
  Power,
  RefreshCw,
  Terminal,
  ShieldCheck,
  Unplug,
} from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuSeparator,
  Tooltip,
} from "@/components/ui";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { ROW_ACTION_BUTTON_SIZE, rowActionsClassName } from "@/components/ui/rowState";
import { FolderTreeMenuItems } from "./FolderTreeMenu";
import { t } from "@/i18n/catalog";

/** Props for {@link AgentMoreMenu}. */
export interface AgentMoreMenuProps {
  agentId: string;
  agentName: string;
  /** Offer "Update agent…" (the agent can be updated from here). */
  canUpdate: boolean;
  /** Offer "Replace with verified agent…": the agent was installed unverified (#7880). */
  canReplaceUnverified: boolean;
  onReplaceUnverified: () => void;
  onNewFolder: () => void;
  onRefresh: () => void;
  onRunningSessions: () => void;
  onUpdate: () => void;
  onDisconnect: () => void;
  /** Asks first: opens the shared shutdown confirm (#7123). */
  onShutdown: () => void;
  /** Passed to the menu content, so New folder's input keeps focus (#5322). */
  onCloseAutoFocus: (event: Event) => void;
  /** Whether the agent has saved folders: Collapse/Expand all need one. */
  hasFolders: boolean;
  /** Collapse all / Expand all of the agent's folders (#7986). */
  onSetAllFoldersExpanded: (expanded: boolean) => void;
}

/**
 * A connected agent row's "…" menu (#5851): the agent's less frequent
 * actions in one labelled menu instead of bare icons that took a row of their
 * own. Disconnect and Shut down agent stay two distinct teardown intents
 * (#1237): both end the open tabs on the agent, and background sessions keep
 * running either way; Shut down agent also stops the agent with its tunnels and
 * services, after a confirm (#7123). Its button is the shared row-action
 * size and shows at rest, a pinned row action (#8050).
 */
export function AgentMoreMenu({
  agentId,
  agentName,
  canUpdate,
  canReplaceUnverified,
  onReplaceUnverified,
  onNewFolder,
  onRefresh,
  onRunningSessions,
  onUpdate,
  onDisconnect,
  onShutdown,
  onCloseAutoFocus,
  hasFolders,
  onSetAllFoldersExpanded,
}: AgentMoreMenuProps) {
  return (
    <DropdownMenuRoot>
      <Tooltip content="More actions" side="top">
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size={ROW_ACTION_BUTTON_SIZE}
            iconOnly
            className={rowActionsClassName({ pinned: true })}
            icon={<MoreHorizontal size={ICON_SIZE.xs} />}
            aria-label={`More actions for ${agentName}`}
            data-testid={`agent-more-${agentId}`}
          />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={onCloseAutoFocus}
        data-testid={`agent-more-menu-${agentId}`}
      >
        <MenuItem onSelect={onNewFolder} data-testid={`agent-new-folder-${agentId}`}>
          <FolderPlus size={ICON_SIZE.sm} />
          New folder
        </MenuItem>
        {/* The folder tree's tools, as in every foldered list (#7907, #7986). The
            agent keeps its folders in name order (#7496): no Sort by name. */}
        <FolderTreeMenuItems
          testIdPrefix={`agent-${agentId}`}
          hasFolders={hasFolders}
          onCollapseAll={() => onSetAllFoldersExpanded(false)}
          onExpandAll={() => onSetAllFoldersExpanded(true)}
        />
        <MenuSeparator />
        <MenuItem onSelect={onRefresh} data-testid={`agent-refresh-${agentId}`}>
          <RefreshCw size={ICON_SIZE.sm} />
          Refresh sessions
        </MenuItem>
        <MenuItem onSelect={onRunningSessions} data-testid={`agent-running-sessions-${agentId}`}>
          <Terminal size={ICON_SIZE.sm} />
          Running sessions…
        </MenuItem>
        {canUpdate && (
          <MenuItem onSelect={onUpdate} data-testid={`agent-update-${agentId}`}>
            <ArrowUpCircle size={ICON_SIZE.sm} />
            Update agent…
          </MenuItem>
        )}
        {canReplaceUnverified && (
          <MenuItem
            onSelect={onReplaceUnverified}
            data-testid={`agent-replace-unverified-${agentId}`}
          >
            <ShieldCheck size={ICON_SIZE.sm} />
            {t("agent.replaceUnverified.label")}
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem
          onSelect={onDisconnect}
          icon={<Unplug size={ICON_SIZE.sm} />}
          description={t("agent.disconnect.description")}
          data-testid={`agent-disconnect-${agentId}`}
        >
          {t("agent.disconnect.label")}
        </MenuItem>
        <MenuItem
          onSelect={onShutdown}
          icon={<Power size={ICON_SIZE.sm} />}
          data-testid={`agent-shutdown-${agentId}`}
        >
          {t("agent.shutdown.label")}
        </MenuItem>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
