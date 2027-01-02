import type { BulkRowMenuItemsProps } from "@/components/Sidebar/BulkRowMenuItems";
import type { EditorField } from "@/components/ServiceEditor/editorView";
import { useServiceNextStep } from "@/hooks/useServiceNextStep";
import {
  ServiceListItem,
  type ServiceRowAction,
  type ServiceRowPlace,
} from "@/components/ServiceListItem";
import type { ReorderRow } from "@/hooks/useListReorder";
import type { TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import type { InlineRenameInputProps } from "@/components/ui";
import type { SearchHit } from "@/utils/searchHighlight";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import { tunnelModel, withoutAgent, type ServiceContext } from "@/utils/serviceModel";
import {
  isAgentHost,
  reportedReachability,
  resolveTunnelHost,
  tunnelHostBadge,
} from "@/utils/tunnelHost";
import type { PairStatus } from "@/utils/tunnelChain";
import { tunnelRowTooltip } from "./tunnelRowTooltip";
import { t } from "@/i18n/catalog";

interface TunnelListItemProps {
  tunnel: TunnelConfig;
  state: TunnelState | undefined;
  /** The agents, connections and network around it. */
  context: ServiceContext;
  /** Start (also Retry) the tunnel. May be async so the button shows a pending state. */
  onStart: (tunnelId: string) => void | Promise<void>;
  /** Stop the tunnel. May be async so the button shows a pending state. */
  onStop: (tunnelId: string) => void | Promise<void>;
  /**
   * Force-reconnect a connected tunnel (tear down + restart) even if liveness
   * has not fired yet — covers a stale-but-green tunnel the supervisor is slow
   * to notice (#1243). May be async so the button shows a pending state.
   */
  onReconnect: (tunnelId: string) => void | Promise<void>;
  onEdit: (tunnelId: string, field?: EditorField) => void;
  /** Open its editor on Activity (#6028, slice 9). */
  onActivity?: (tunnelId: string) => void;
  onDuplicate: (tunnelId: string) => void;
  onDelete: (tunnelId: string) => void;
  /** Listen on another port of this computer, and start. */
  onUsePort: (tunnelId: string, port: number) => void | Promise<void>;
  /** The list's roving props for the row (ref, tabIndex, role, aria-level, onFocus). */
  rowProps?: TreeListRowRoving;
  /** The names of the services beside it, for the shared name cut (#8114). */
  siblingNames?: readonly string[];
  /** Why the row matched the search (#8570); nothing while none runs. */
  searchHit?: SearchHit;
  /** Rename it in place (F2, the menu's Rename, #7908). */
  onRename?: () => void;
  /** The inline rename field while the row is being renamed. */
  rename?: InlineRenameInputProps;
  /** It was just saved from its editor: the shared just-saved mark (#8029). */
  justSaved?: boolean;
  /** The shared reorder row, in the Services list's user order (#9278). */
  reorder?: ReorderRow;
  /** Where its menu moves it (#9278). */
  place?: ServiceRowPlace;
  /** Its menu while it is part of a multi-selection (#9698). */
  bulk?: BulkRowMenuItemsProps;
  /**
   * Render this row as a chained **companion** (#2597) — nested under its parent
   * with a link badge and its own "this computer" host badge.
   */
  nested?: boolean;
  /** Whether the row stands under its agent's line, which says what it shares. */
  underAgent?: boolean;
  /**
   * The combined pair status when this row belongs to a chained pair: whether
   * `localhost:PORT` works here, which the parent's row says when it does not.
   */
  pairStatus?: PairStatus;
  /**
   * True when this parent's companion has become redundant (the parent was
   * widened or re-hosted to this computer) — offers to remove the stale hop.
   */
  companionRedundant?: boolean;
  /** Remove the linked companion (redundant-hop cleanup, or the degraded fix). */
  onRemoveCompanion?: () => void;
}

/**
 * The row of an SSH tunnel: the shared {@link ServiceListItem} (#6028), plus what
 * only a tunnel has, the state of a chained hop (#2597). Its type and forwarding
 * are in its tooltip (#5770, #8199); the traffic is on its Activity view.
 */
export function TunnelListItem({
  tunnel,
  state,
  context,
  onStart,
  onStop,
  onReconnect,
  onEdit,
  onActivity,
  onDuplicate,
  onDelete,
  onUsePort,
  rowProps,
  siblingNames,
  searchHit,
  onRename,
  rename,
  justSaved = false,
  reorder,
  place,
  bulk,
  nested = false,
  underAgent = false,
  pairStatus,
  companionRedundant = false,
  onRemoveCompanion,
}: TunnelListItemProps) {
  const own = tunnelModel(
    tunnel,
    state,
    context,
    pairStatus && { role: nested ? "hop" : "parent", status: pairStatus }
  );
  const model = underAgent ? withoutAgent(own) : own;
  const onNextStep = useServiceNextStep(model, {
    edit: onEdit,
    listenOn: onUsePort,
    sshConnectionId: tunnel.sshConnectionId,
    restart: onReconnect,
  });
  // Who reaches it, as its agent reported (#2199): the tooltip's address line.
  const tunnelHost = resolveTunnelHost(tunnel);
  const hostAgentName = isAgentHost(tunnelHost)
    ? (context.agents.find((a) => a.id === tunnelHost.agentId)?.name ?? tunnelHost.agentId)
    : undefined;
  const reach =
    model.state === "running" && state?.reachableFrom
      ? reportedReachability(
          state.reachableFrom,
          tunnelHostBadge(tunnelHost, hostAgentName).label,
          state.boundAddress
        )
      : null;
  const tooltip = tunnelRowTooltip(tunnel, reach?.label);

  const onAction = (action: ServiceRowAction): void | Promise<void> => {
    switch (action) {
      case "start":
      case "retry":
        return onStart(tunnel.id);
      case "stop":
      case "stopWaiting":
        return onStop(tunnel.id);
      case "restart":
        return onReconnect(tunnel.id);
      case "edit":
        return onEdit(tunnel.id);
      case "duplicate":
        return onDuplicate(tunnel.id);
      case "delete":
        return onDelete(tunnel.id);
      case "activity":
        return onActivity?.(tunnel.id);
    }
  };

  // A redundant hop (#2597) is the row's warning, its tooltip line and a menu entry.
  const extra =
    companionRedundant && onRemoveCompanion
      ? {
          text: t("tunnel.hop.redundant"),
          testId: `tunnel-redundant-${tunnel.id}`,
          action: {
            label: t("tunnel.hop.remove"),
            testId: `tunnel-remove-redundant-${tunnel.id}`,
            onSelect: onRemoveCompanion,
          },
        }
      : undefined;

  return (
    <ServiceListItem
      model={model}
      tooltip={tooltip}
      onAction={onAction}
      onNextStep={onNextStep}
      extra={extra}
      hop={nested}
      className={nested ? "tunnel-item--nested" : undefined}
      rowProps={rowProps}
      siblingNames={siblingNames}
      searchHit={searchHit}
      onRename={onRename}
      rename={rename}
      justSaved={justSaved}
      reorder={reorder}
      place={place}
      bulk={bulk}
    />
  );
}
