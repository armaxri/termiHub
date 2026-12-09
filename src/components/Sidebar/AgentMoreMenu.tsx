import {
  ArrowUpCircle,
  FolderPlus,
  MoreHorizontal,
  Power,
  RefreshCw,
  Terminal,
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
import { t } from "@/i18n/catalog";

/** Props for {@link AgentMoreMenu}. */
export interface AgentMoreMenuProps {
  agentId: string;
  agentName: string;
  /** Offer "Update agent…" (the agent can be updated from here). */
  canUpdate: boolean;
  onNewFolder: () => void;
  onRefresh: () => void;
  onRunningSessions: () => void;
  onUpdate: () => void;
  onDisconnect: () => void;
  /** Asks first: opens the shared shutdown confirm (#7123). */
  onShutdown: () => void;
  /** Passed to the menu content, so New folder's input keeps focus (#5322). */
  onCloseAutoFocus: (event: Event) => void;
}

/**
 * A connected agent row's "…" menu (R-013, #5851): the agent's less frequent
 * actions in one labelled menu instead of bare icons that took a row of their
 * own. Disconnect and Shut down agent stay two distinct teardown intents (G9,
 * #1237): both end the open tabs on the agent, and background sessions keep
 * running either way; Shut down agent also stops the agent with its tunnels and
 * services, after a confirm (#7123).
 */
export function AgentMoreMenu({
  agentId,
  agentName,
  canUpdate,
  onNewFolder,
  onRefresh,
  onRunningSessions,
  onUpdate,
  onDisconnect,
  onShutdown,
  onCloseAutoFocus,
}: AgentMoreMenuProps) {
  return (
    <DropdownMenuRoot>
      <Tooltip content="More actions" side="top">
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<MoreHorizontal size={ICON_SIZE.md} />}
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
