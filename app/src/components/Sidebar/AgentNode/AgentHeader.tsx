import type { ReorderRow } from "@/hooks/useListReorder";
import { RemoteAgentDefinition } from "@/types/connection";
import { treeRowKeyShortcuts } from "@/utils/treeRowKeys";
import type { MatchRange } from "@/utils/textHighlight";
import type { InlineRenameInputProps } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { ConnectionTypeIcon } from "@/utils/connectionIcons";
import { tf } from "@/i18n/catalog";
import { TreeListRow } from "../TreeListRow";
import { treeRowPaddingLeft } from "../TreeRow";
import { AGENT_HEADER_CLASS, AGENT_ROW_ATTRIBUTE } from "./agentHeaderHelpers";
import type { AgentHeaderActions, AgentHeaderView } from "./agentHeaderTypes";
import { AgentHeaderAction } from "./AgentHeaderAction";
import { AgentHeaderMenuItems } from "./AgentHeaderMenuItems";
import { AgentHeaderMark, type AgentHeaderMarkState } from "./AgentHeaderMark";

/** Props of {@link AgentHeader}. */
export interface AgentHeaderProps {
  agent: RemoteAgentDefinition;
  /** The shared reorder row of the agent (#7906). */
  reorder: ReorderRow;
  /** Row-action and reorder keys on the header (#5181, #4641). */
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  /** The header's tooltip lines under its name, the shared recipe (#8199). */
  details: readonly string[];
  /** Its one mark (#8251). */
  mark: AgentHeaderMarkState;
  /** What the reason line under it says: read with the row (#9338). */
  reason?: string;
  /** What the filter matched in the agent's name (#6848). */
  agentNameHighlight: MatchRange | null;
  /** The inline rename field while the agent is renamed in place (#8468). */
  rename?: InlineRenameInputProps;
  /** The header row button, for focus after a rename (#8468). */
  rowRef?: (el: HTMLElement | null) => void;
  /** Whether the row is its section's one Tab stop (#8593). */
  tabStop: boolean;
  /** The row gained focus: it becomes the section's Tab stop (#8593). */
  onFocus: () => void;
  view: AgentHeaderView;
  actions: AgentHeaderActions;
}

/**
 * An agent's header row on the shared one-line row (#8251), as every other
 * list's, and a tree item of the Remote agents section's one roving tree
 * (#8593): the chevron, the server icon, the name on one line (cut, the
 * tooltip names it) and its one state mark; its one action and "…" show on
 * hover, focus and selection. Right-click, "…" and Shift+F10 show one menu;
 * F2 and its Rename rename it in place, as every row (#8468).
 */
export function AgentHeader({
  agent,
  reorder,
  onKeyDown,
  details,
  reason,
  mark,
  agentNameHighlight,
  rename,
  rowRef,
  tabStop,
  onFocus,
  view,
  actions,
}: AgentHeaderProps) {
  const { toggleRemoteAgent, newFolderMenu } = actions;
  return (
    <TreeListRow
      menu={(menu) => (
        <AgentHeaderMenuItems agent={agent} view={view} actions={actions} menu={menu} />
      )}
      name={agent.name}
      icon={<ConnectionTypeIcon type="remote" size={ICON_SIZE.sm} aria-hidden />}
      // A tree item of the Remote agents tree (#8593): its connections are its group.
      expanded={agent.isExpanded}
      nameHighlight={agentNameHighlight}
      mark={<AgentHeaderMark agentId={agent.id} state={mark} />}
      action={<AgentHeaderAction agent={agent} view={view} actions={actions} />}
      details={details}
      reason={reason}
      ariaLabel={`${agent.name}, ${mark.text}`}
      rowProps={{
        ref: rowRef,
        tabIndex: tabStop ? 0 : -1,
        onFocus,
        "aria-level": 1,
        "aria-keyshortcuts": treeRowKeyShortcuts({ rename: true, delete: true }),
      }}
      indentPx={treeRowPaddingLeft(0)}
      reorder={reorder}
      rename={rename}
      renameTestId={`agent-header-rename-${agent.id}`}
      onClick={() => toggleRemoteAgent(agent.id)}
      onKeyDown={onKeyDown}
      contextLabel={tf("rowMenu.more", { name: agent.name })}
      onMenuCloseAutoFocus={newFolderMenu.onCloseAutoFocus}
      className={AGENT_HEADER_CLASS}
      wrapperTestId={`agent-header-${agent.id}`}
      testId={`agent-row-${agent.id}`}
      nameTestId={`agent-name-${agent.id}`}
      moreTestId={`agent-more-${agent.id}`}
      moreMenuTestId={`agent-more-menu-${agent.id}`}
      dataAttributes={{ [AGENT_ROW_ATTRIBUTE]: agent.id }}
    />
  );
}
