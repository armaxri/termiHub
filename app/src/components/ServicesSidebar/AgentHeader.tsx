import type React from "react";
import { Play, Server } from "lucide-react";
import { Button, MenuItem, Tooltip } from "@/components/ui";
import { TreeListRow, TreeRowMark, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { wordMark } from "@/components/Sidebar/wordMark";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { localKeyShortcut } from "@/services/localKeys";
import { fireAndForget } from "@/utils/frontendLog";
import { t, tf } from "@/i18n/catalog";
import { offlineAgentOf, type ServiceModel } from "@/utils/serviceModel";
import type { AgentRow } from "@/utils/serviceRows";
import { agentCount, agentHeaderTooltip } from "./agentHeaderTooltip";

interface AgentHeaderProps {
  row: AgentRow;
  /** Open or close its section (#9279). */
  onToggle: () => void;
  onConnect: () => void | Promise<void>;
  onKeepAll: (models: readonly ServiceModel[]) => void | Promise<void>;
  /** The list's roving props for the line (ref included). */
  rowProps: TreeListRowRoving;
}

/** Keys that open or close an agent's section: the tree's ArrowRight and ArrowLeft. */
function agentToggleKey(e: React.KeyboardEvent, open: boolean): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  return (e.key === "ArrowLeft" && open) || (e.key === "ArrowRight" && !open);
}

/**
 * The line of an offline agent (#6888) inside its group (#9279), on the shared
 * tree row (#8147) as an agent in Connections: the chevron, its icon, its name
 * and the one "Offline" mark, with Connect agent as its hover action, as
 * Connect is on a connection. A click, Space and the arrow keys open and close
 * its section, which stays as the user left it. How many services it has and
 * what they do while it is gone are its tooltip; Connect agent and Keep all
 * running are its menu. Enter connects it.
 */
export function AgentHeader({ row, onToggle, onConnect, onKeepAll, rowProps }: AgentHeaderProps) {
  // Not the part of a chained tunnel that runs here.
  const own = row.models.filter((model) => offlineAgentOf(model) === row.agentId);
  // Said once, for all of them.
  const pending = own.length > 0 && own.every((model) => model.state === "stopping");
  const id = row.agentId;
  // An agent stands in each group it has services in: its test ids name the group.
  const testKey = `${row.kind}-${id}`;
  const offline = t("service.agent.offline");
  const mark = wordMark("treeRow.mark.offline", agentCount(own.length));
  const connectLabel = t("service.next.connectAgent");
  const connect = () => fireAndForget(Promise.resolve(onConnect()), `connect agent ${id}`);
  const menu = (
    <>
      <MenuItem
        icon={<Play size={ICON_SIZE.sm} />}
        shortcut={localKeyShortcut("listRow", "activate")}
        onSelect={connect}
        data-testid={`service-agent-menu-connect-${testKey}`}
      >
        {connectLabel}
      </MenuItem>
      {pending && (
        <MenuItem
          onSelect={() => fireAndForget(Promise.resolve(onKeepAll(own)), `keep services ${id}`)}
          data-testid={`service-agent-keep-${testKey}`}
        >
          {t("service.agent.keepAll")}
        </MenuItem>
      )}
    </>
  );
  return (
    <TreeListRow
      menu={menu}
      name={row.name}
      // The icon and size of the same agent in Connections (#8163), and its chevron (#9279).
      icon={<Server size={ICON_SIZE.sm} aria-hidden="true" />}
      expanded={row.open}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (!agentToggleKey(e, row.open)) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) onToggle();
      }}
      mark={<TreeRowMark {...mark} testId={`service-agent-count-${testKey}`} />}
      action={
        <Tooltip content={connectLabel} side="top">
          <Button
            variant="ghost"
            size={ROW_ACTION_BUTTON_SIZE}
            iconOnly
            className={`connection-tree__connect ${rowActionsClassName()}`}
            aria-label={connectLabel}
            // Pointer-only, as a connection's Connect: Enter and the menu reach it.
            aria-hidden="true"
            tabIndex={-1}
            data-testid={`service-agent-connect-${testKey}`}
            icon={<Play size={ROW_ACTION_ICON_SIZE} />}
            onClick={(e) => {
              e.stopPropagation();
              return onConnect();
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          />
        </Tooltip>
      }
      details={agentHeaderTooltip(own, pending)}
      ariaLabel={`${row.name}, ${offline}`}
      rowProps={rowProps}
      indentPx={treeRowPaddingLeft(0)}
      onDoubleClick={connect}
      contextLabel={tf("rowMenu.more", { name: row.name })}
      className="services-sidebar__agent"
      testId={`service-agent-${testKey}`}
      moreTestId={`service-agent-more-${testKey}`}
    />
  );
}
