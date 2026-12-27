import type { BulkRowMenuItemsProps } from "@/components/Sidebar/BulkRowMenuItems";
import type { ServiceRowPlace } from "@/components/ServiceListItem";
import type { InlineRenameInputProps } from "@/components/ui";
import type { TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import type { ReorderRow } from "@/hooks/useListReorder";
import type { AppState } from "@/store/appStore";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import type { ServiceContext } from "@/utils/serviceModel";
import type { ServiceRow } from "@/utils/serviceRows";
import type { SearchHit } from "@/utils/searchHighlight";
import { findCompanion, isCompanionRedundant } from "@/utils/tunnelChain";
import { EmbeddedServerItem } from "./EmbeddedServerItem";
import { TunnelListItem } from "./TunnelListItem";
import { pairStatusOf } from "./useServiceEntries";
import type { useFileServerActions } from "./useFileServerActions";
import type { useTunnelActions } from "./useTunnelActions";

/** A service row's list wiring: the shared tree row's roving props (#8114). */
export interface ServiceRowProps {
  rowProps: TreeListRowRoving;
  /** The names of the services shown, for the shared name cut. */
  siblingNames?: readonly string[];
  /** Why the row matched the search (#8570). */
  searchHit?: SearchHit;
  /** Its inline rename (#7908). */
  onRename?: () => void;
  rename?: InlineRenameInputProps;
  /** The service was just saved from its editor (#8029). */
  justSaved?: boolean;
  /** The shared reorder row (#9278). */
  reorder?: ReorderRow;
  /** Where its menu moves it (#9278); none on a chained hop. */
  place?: ServiceRowPlace;
  /** Its menu while it is part of a multi-selection (#9698). */
  bulk?: BulkRowMenuItemsProps;
}

/** What a tunnel or file server row is drawn from. */
export interface ServiceItemSources {
  tunnels: AppState["tunnels"];
  tunnelStates: AppState["tunnelStates"];
  servers: AppState["embeddedServers"];
  serverStates: AppState["embeddedServerStates"];
  context: ServiceContext;
  tunnelActions: ReturnType<typeof useTunnelActions>;
  serverActions: ReturnType<typeof useFileServerActions>;
}

type ServiceItemRow = ServiceRow & { type: "service" };

function tunnelRow(row: ServiceItemRow, props: ServiceRowProps, sources: ServiceItemSources) {
  const { tunnels, tunnelStates, context, tunnelActions } = sources;
  const tunnel = tunnels.find((item) => item.id === row.entry.model.id);
  if (!tunnel) return null;
  const parent = tunnels.find((item) => item.id === row.entry.parentId);
  const companion = parent ? undefined : findCompanion(tunnels, tunnel.id);
  return (
    <TunnelListItem
      tunnel={tunnel}
      state={tunnelStates[tunnel.id]}
      context={context}
      onStart={tunnelActions.start}
      onStop={tunnelActions.stop}
      onReconnect={tunnelActions.restart}
      onEdit={tunnelActions.edit}
      onActivity={tunnelActions.activity}
      onDuplicate={tunnelActions.duplicate}
      onDelete={tunnelActions.remove}
      onUsePort={tunnelActions.usePort}
      nested={parent !== undefined}
      underAgent={row.underAgent}
      pairStatus={pairStatusOf(tunnel, parent, tunnels, tunnelStates)}
      companionRedundant={companion !== undefined && isCompanionRedundant(tunnel)}
      onRemoveCompanion={companion && (() => tunnelActions.remove(companion.id))}
      {...props}
    />
  );
}

function serverRow(row: ServiceItemRow, props: ServiceRowProps, sources: ServiceItemSources) {
  const { servers, serverStates, context, serverActions } = sources;
  const server: EmbeddedServerConfig | undefined = servers.find(
    (item) => item.id === row.entry.model.id
  );
  if (!server) return null;
  return (
    <EmbeddedServerItem
      config={server}
      state={serverStates[server.id]}
      context={context}
      onStart={serverActions.start}
      onStop={serverActions.stop}
      onRestart={serverActions.restart}
      onEdit={serverActions.edit}
      onActivity={serverActions.activity}
      onDuplicate={serverActions.duplicate}
      onDelete={serverActions.remove}
      onUsePort={serverActions.usePort}
      underAgent={row.underAgent}
      {...props}
    />
  );
}

/** The row of a tunnel or a file server, by its kind; none once it is gone. */
export function renderServiceItem(
  row: ServiceItemRow,
  props: ServiceRowProps,
  sources: ServiceItemSources
) {
  return row.entry.model.kind === "tunnel"
    ? tunnelRow(row, props, sources)
    : serverRow(row, props, sources);
}
