import type { BulkRowMenuItemsProps } from "@/components/Sidebar/BulkRowMenuItems";
import type { EditorField } from "@/components/ServiceEditor/editorView";
import {
  ServiceListItem,
  type ServiceRowAction,
  type ServiceRowPlace,
} from "@/components/ServiceListItem";
import type { ReorderRow } from "@/hooks/useListReorder";
import type { InlineRenameInputProps } from "@/components/ui";
import type { SearchHit } from "@/utils/searchHighlight";
import type { TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { told, useServiceNextStep } from "@/hooks/useServiceNextStep";
import { fileServerModel, withoutAgent, type ServiceContext } from "@/utils/serviceModel";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import { serverRowTooltip } from "./serverRowTooltip";

interface Props {
  config: EmbeddedServerConfig;
  state: ServerState | undefined;
  /** The agents, connections and network around it. */
  context: ServiceContext;
  onStart: (id: string) => void | Promise<void>;
  onStop: (id: string) => void | Promise<void>;
  onRestart: (id: string) => void | Promise<void>;
  onEdit: (id: string, field?: EditorField) => void;
  /** Open its editor on Activity (#6028, slice 9). */
  onActivity?: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  /** Listen on another port, and start. */
  onUsePort: (id: string, port: number) => void | Promise<void>;
  /** Whether the row stands under its agent's line, which says what it shares. */
  underAgent?: boolean;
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
}

/**
 * The row of a file server: the shared {@link ServiceListItem} (#6028). Its
 * Activity opens in its editor (slice 9).
 */
export function EmbeddedServerItem({
  config,
  state,
  context,
  onStart,
  onStop,
  onRestart,
  onEdit,
  onActivity,
  onDuplicate,
  onDelete,
  onUsePort,
  underAgent = false,
  rowProps,
  siblingNames,
  searchHit,
  onRename,
  rename,
  justSaved = false,
  reorder,
  place,
  bulk,
}: Props) {
  const own = fileServerModel(config, state, context);
  const model = underAgent ? withoutAgent(own) : own;
  const tooltip = serverRowTooltip(config);

  const tell = (what: string, work: void | Promise<void>) => told(what, config.name, work);
  // A start's failure toast is keyed to the server (#6248).
  const service = { kind: "fileServer" as const, id: config.id };
  const restart = (id: string) => told("restart", config.name, onRestart(id), service);
  const onNextStep = useServiceNextStep(model, { edit: onEdit, listenOn: onUsePort, restart });

  const onAction = (action: ServiceRowAction): void | Promise<void> => {
    switch (action) {
      case "start":
      case "retry":
        return told("start", config.name, onStart(config.id), service);
      case "stop":
      case "stopWaiting":
        return tell("stop", onStop(config.id));
      case "restart":
        return restart(config.id);
      case "activity":
        return onActivity?.(config.id);
      case "edit":
        return onEdit(config.id);
      case "duplicate":
        return onDuplicate(config.id);
      case "delete":
        return onDelete(config.id);
    }
  };

  return (
    <ServiceListItem
      model={model}
      tooltip={tooltip}
      onAction={onAction}
      onNextStep={onNextStep}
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
