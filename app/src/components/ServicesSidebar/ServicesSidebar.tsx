import { LockedStoreState } from "@/components/Settings/LockedStoreState";
import { useLockedStores } from "@/hooks/useLockedStores";
import { lockedCreateReason, type LockedStore } from "@/utils/lockedStores";
import { useCallback, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import {
  ServiceRowRunsContext,
  useServiceRowRuns,
  type ServiceRowPlace,
} from "@/components/ServiceListItem";
import { ReorderList } from "@/components/ui/ReorderList";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { InlineFolderInput } from "@/components/Sidebar/InlineFolderInput";
import {
  ConfirmDialog,
  SidebarEmptyState,
  SidebarSearch,
  ShowOnlyChips,
  ShowOnlyShown,
  StopIcon,
  toast,
} from "@/components/ui";
import { captureDeleteFocus } from "@/utils/deleteFocus";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useJustSavedRowOf } from "@/hooks/useJustSavedRow";
import { serviceItemKey } from "@/store/savedRows";
import { useServiceLifecycleConfirm } from "@/hooks/useServiceLifecycleConfirm";
import { t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import {
  serviceCounts,
  serviceOnlyLabel,
  type ServiceHealth,
  type ServiceKind,
} from "@/utils/serviceModel";
import {
  activeFilter,
  serviceRowKey,
  serviceRowLevel,
  serviceRows,
  serviceSearchFields,
  type ServiceRow,
} from "@/utils/serviceRows";
import { searchCountLabel, searchHit } from "@/utils/searchHighlight";
import { AgentHeader } from "./AgentHeader";
import { GroupHeader } from "./GroupHeader";
import { newServiceGroups } from "./newServiceEntries";
import { NewButtons } from "./NewServiceButtons";
import { ServiceFolderNode } from "./ServiceFolderNode";
import { renderServiceItem, type ServiceItemSources } from "./serviceItemRow";
import { ServiceReorderRow } from "./ServiceReorderRow";
import { rowLabel, serviceRunActions } from "./serviceRowNav";
import { useServiceGroupSections } from "./serviceSections";
import { EmptyText } from "./ServicesEmptyText";
import { useServicesView } from "./servicesView";
import {
  GROUP_STORE,
  KIND_STORE,
  groupOfKind,
  serviceMoreMenu,
  serviceNewMenu,
} from "./servicesToolbarMenus";
import { useFileServerActions } from "./useFileServerActions";
import { useServiceEntries } from "./useServiceEntries";
import { useServiceFolderUi } from "./useServiceFolderUi";
import { useServiceReveal } from "./useServiceReveal";
import { SERVICE_FOLDER_DRAG_TYPE, useServiceFolders } from "./useServiceFolders";
import { useServicesStopAll } from "./useServicesStopAll";
import { SERVICE_REORDER_TYPE, useServiceTree } from "./useServiceTree";
import { useTunnelActions } from "./useTunnelActions";
import {
  selectionGroupOf,
  useServiceBulkActions,
  useServiceSelection,
} from "./useServiceSelection";
import { SelectionCountLine } from "@/components/Sidebar/SelectionCountLine";
import "./ServicesSidebar.css";

/**
 * The Services sidebar (#6028): every SSH tunnel and file server in one list, to
 * find, run, change and make one. It replaces the SSH tunnels and the file
 * servers' sidebar.
 *
 * Two groups in a fixed order, each in the user's order with its own folders
 * (#9278); the services of an offline agent stand under one line of it at the
 * group's end, which opens and closes as a group does (#9279). Nothing moves by
 * state: the counts above the list show only the services that need a look.
 */
export function ServicesSidebar() {
  const tunnels = useAppStore((s) => s.tunnels);
  const tunnelStates = useAppStore((s) => s.tunnelStates);
  const servers = useAppStore((s) => s.embeddedServers);
  // The service just saved from its editor shows the shared mark (#8029).
  const justSaved = useJustSavedRowOf(
    "services",
    (key) =>
      tunnels.some((item) => serviceItemKey("tunnel", item.id) === key) ||
      servers.some((item) => serviceItemKey("fileServer", item.id) === key)
  );
  const serverStates = useAppStore((s) => s.embeddedServerStates);
  const { entries, context } = useServiceEntries(true);
  const connectAgent = useConnectAgent();

  const models = useMemo(() => entries.map((entry) => entry.model), [entries]);

  const modelOf = useCallback(
    (id: string) =>
      entries.find((entry) => entry.model.id === id)?.model ?? { name: t("service.unnamed") },
    [entries]
  );
  const { closed, toggleGroup } = useServiceGroupSections();
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<ServiceHealth | null>(null);

  const filter = activeFilter(entries, only);
  const searching = query.trim() !== "";
  // Each group's folders (#9278): what was asked for shows open, so a search
  // or a chip leaves nothing to open or close.
  const folderTree = useServiceFolders(searching || filter !== null);
  const rows = useMemo(
    () =>
      serviceRows({
        entries,
        query,
        only,
        closed,
        folders: folderTree.folders,
        hiddenFolders: folderTree.hidden,
      }),
    [entries, query, only, closed, folderTree.folders, folderTree.hidden]
  );
  // The multi-selection (#9698), the one every foldered list has, within one
  // group: Shift/Ctrl/Cmd+click, Shift+Arrow, Ctrl/Cmd+A, the bulk menu.
  const listSelection = useServiceSelection(rows);
  const listRef = useRef<HTMLDivElement>(null);
  const listElement = useCallback(() => listRef.current, []);
  // Focus goes on to the next row, and back to the folder after Undo (#9734).
  const requestDeleteOfFolder = folderTree.requestDelete;
  const requestFolderDelete = useCallback(
    (kind: ServiceKind, id: string) =>
      requestDeleteOfFolder(
        kind,
        id,
        captureDeleteFocus(listElement, [`service-folder-toggle-${id}`])
      ),
    [requestDeleteOfFolder, listElement]
  );
  const clearSelection = listSelection.selection.clearSelection;
  // The group the multi-selection is in (#9698 keeps it in one): its line
  // shows under that group's header (#9818).
  const selectionGroup = selectionGroupOf(listSelection.selection.selectedIds);
  const lifecycle = useServiceLifecycleConfirm();
  const tunnelActions = useTunnelActions(modelOf, lifecycle.request, clearSelection);
  const serverActions = useFileServerActions(modelOf, lifecycle.request, clearSelection);
  const bulk = useServiceBulkActions({
    selection: listSelection,
    tunnelActions,
    serverActions,
    folderTree,
    list: listElement,
    entries,
    lifecycle,
  });
  // The group lines and the status bar say how many run, so the counts above
  // the list do not say it a third time (#6320, #6342): they are the problems
  // that need a look, and pressing one shows only those rows. "Running" stays
  // only while it is the filter, to turn it off.
  const counts = serviceCounts(models).filter(
    (count) => count.id !== "running" || filter === "running"
  );
  const showCounts = !searching && counts.length > 0;

  const toggleFolder = folderTree.toggle;
  const editService = useCallback(
    (kind: ServiceKind, id: string) =>
      kind === "tunnel" ? tunnelActions.edit(id) : serverActions.edit(id),
    [tunnelActions, serverActions]
  );
  const activate = useCallback(
    (row: ServiceRow) => {
      switch (row.type) {
        case "group":
          return toggleGroup(row.id);
        case "agent":
          return void connectAgent(row.agentId);
        case "folder":
          return toggleFolder(row.kind, row.folder.id);
        case "service":
          return editService(row.entry.model.kind, row.entry.model.id);
      }
    },
    [toggleGroup, connectAgent, editService, toggleFolder]
  );
  // F2 and the row menu's Rename rename a tunnel or file server in place
  // (#7908). Its name is not part of what runs, so a running one keeps going.
  const saveTunnel = useAppStore((s) => s.saveTunnel);
  const reorderTunnels = useAppStore((s) => s.reorderTunnels);
  const saveEmbeddedServer = useAppStore((s) => s.saveEmbeddedServer);
  const renaming = useInlineRename({
    rename: async (key, name) => {
      try {
        const tunnel = tunnels.find((item) => serviceItemKey("tunnel", item.id) === key);
        if (tunnel) return await saveTunnel({ ...tunnel, name });
        const server = servers.find((item) => serviceItemKey("fileServer", item.id) === key);
        if (server) await saveEmbeddedServer({ ...server, name });
      } catch (err) {
        toast.failure({ title: t("service.rename.failed"), reason: err });
      }
    },
    focusRow: (key) =>
      nav.focusRow(
        rows.findIndex(
          (row) =>
            row.type === "service" &&
            serviceItemKey(row.entry.model.kind, row.entry.model.id) === key
        )
      ),
  });
  // The rows' names side by side: the shared cut keeps what parts them (#8114).
  const serviceNames = useSiblingNames(
    rows.flatMap((row) =>
      row.type === "service"
        ? [row.entry.model.name]
        : row.type === "folder"
          ? [row.folder.name]
          : []
    )
  );
  // The folder wiring (#9278): the new-folder input, inline names and keys.
  const { creatingIn, setCreatingIn, folderRename, startNewFolder, onListKeyDown } =
    useServiceFolderUi({
      rows,
      folderTree,
      closed,
      toggleGroup,
      clearFilters: () => {
        setQuery("");
        setOnly(null);
      },
      focusRow: (index) => nav.focusRow(index),
      onNavKeyDown: (e) => nav.onKeyDown(e),
    });
  // The user's order within each group (#9278): drag, the move keys and the
  // menu's Move up / down, as in every list with a user order.
  const tree = useServiceTree(rows);
  // Space runs a service row's run control (#9580), the list's shared run key:
  // each row registers what its run control does now.
  const rowRuns = useServiceRowRuns();
  const nav = useFlatRovingNav<ServiceRow, HTMLElement>(rows, rowLabel, activate, {
    // Space on a row of a multi-selection runs the selection (#9818).
    ...serviceRunActions(rowRuns, {
      run: bulk.runSelection,
      has: (key) => listSelection.bulkCountOf(key) > 0,
    }),
    onRename: (row) => {
      if (row.type === "service")
        renaming.start(serviceItemKey(row.entry.model.kind, row.entry.model.id));
      if (row.type === "folder") folderRename[row.kind].start(row.folder.id);
    },
    onDelete: (row) => {
      if (row.type === "folder") requestFolderDelete(row.kind, row.folder.id);
    },
    onMove: (row, delta) => {
      if (row.type === "service") tree.move(row, delta);
    },
    select: listSelection.select,
  });
  // `showService` (#10148): the status-bar chip shows the service that needs a look.
  useServiceReveal({
    entries,
    rows,
    closed,
    toggleGroup,
    folderTree,
    clearFilters: () => {
      setQuery("");
      setOnly(null);
    },
    focusRow: nav.focusRow,
  });

  const noConnection = !context.connections.some(({ config }) => config.type === "ssh");
  const groups = useMemo(() => newServiceGroups(), []);
  // Stores a newer termiHub saved (#9368): their kinds cannot be created here.
  const allLocked = useLockedStores();
  const locked = useMemo<LockedStore[]>(
    () => allLocked.filter((store) => store === "tunnels" || store === "fileServers"),
    [allLocked]
  );
  const offReason = (store: LockedStore) =>
    locked.includes(store) ? lockedCreateReason([store]) : null;
  const openGroups = groups.filter(({ id }) => !locked.includes(GROUP_STORE[id]));
  const setOpenConnections = useServicesView((s) => s.setOpenConnections);
  const { canStopAll, stopAll, keepAll } = useServicesStopAll(entries, models, lifecycle);
  const itemSources: ServiceItemSources = {
    tunnels,
    tunnelStates,
    servers,
    serverStates,
    context,
    // A row of a multi-selection deletes the whole selection (#9698).
    tunnelActions: { ...tunnelActions, remove: (id: string) => bulk.remove("tunnel", id) },
    serverActions: { ...serverActions, remove: (id: string) => bulk.remove("fileServer", id) },
  };

  return (
    <div className="services-sidebar" data-testid="services-sidebar">
      <SidebarToolbar
        aria-label={t("service.actions")}
        actions={[
          {
            id: "new",
            label: t("service.new"),
            // A menu of kinds, so it reads "New ▾" like every such New (#8144).
            shortLabel: t("sidebar.toolbar.new"),
            icon: <Plus size={ICON_SIZE.sm} />,
            primary: true,
            testId: "service-new-btn",
            menu: serviceNewMenu(groups, startNewFolder, offReason),
          },
          {
            id: "stop-all",
            label: t("service.stopAll"),
            icon: <StopIcon size={ICON_SIZE.sm} />,
            disabled: !canStopAll,
            onClick: stopAll,
            testId: "services-stop-all",
          },
          {
            id: "open-connections",
            label: t("service.openConnections"),
            icon: <MEANING_ICONS.openConnections size={ICON_SIZE.sm} />,
            onClick: () => setOpenConnections(true),
            testId: "services-open-connections",
          },
        ]}
        // Collapse / Expand all and Sort, as in every foldered list (#9278).
        menuEntries={serviceMoreMenu(folderTree, () => setQuery(""))}
        overflowLabel={t("service.more")}
        overflowTestId="services-more"
      />
      {locked.length > 0 && <LockedStoreState stores={locked} data-testid="services-locked" />}
      {entries.length === 0 ? (
        // The first step is a choice of kind, so the kinds stand in for the
        // one primary button (#6579). A locked kind offers none (#9368).
        openGroups.length > 0 && (
          <SidebarEmptyState
            icon={MEANING_ICONS.service}
            title={t("service.empty.title")}
            purpose={<EmptyText noConnection={noConnection} />}
            choices={<NewButtons groups={openGroups} />}
            data-testid="services-empty"
          />
        )
      ) : (
        <>
          <SidebarSearch
            things="services"
            hasItems
            value={query}
            onValueChange={setQuery}
            // The one count beside the field, as every view's (#8570).
            matchCount={searchCountLabel(
              query,
              rows.filter((row) => row.type === "service").length
            )}
            countTestId="services-search-count"
            nothingMatches={rows.length === 0}
            onClearSearch={() => {
              setQuery("");
              setOnly(null);
            }}
            noResultsTestId="services-none"
            noResultsClearTestId="services-search-clear"
            data-testid="services-search"
            // Enter opens the top hit, the first service row, the same as
            // Enter on it (#8576).
            onActivateTopHit={() => {
              const top = rows.find((row) => row.type === "service");
              if (top) activate(top);
            }}
          />
          {showCounts && (
            <ShowOnlyChips
              chips={counts}
              only={filter}
              onOnly={setOnly}
              chipTestId={(id) => `service-count-${id}`}
              data-testid="services-counts"
            />
          )}
          {filter !== null && rows.length > 0 && (
            <ShowOnlyShown
              label={serviceOnlyLabel(filter, models)}
              onShowAll={() => setOnly(null)}
              showAllTestId="services-show-all"
              data-testid="services-shown"
            />
          )}
          {/* What a screen reader hears of the multi-selection (#9698): always
              mounted, so it hears the count and the clear (#9722). The line
              itself shows under its group's header (#9818). */}
          <SelectionCountLine
            count={listSelection.count}
            onClear={clearSelection}
            noun="services"
            testIdPrefix="service-selection"
            line={false}
          />
          {rows.length > 0 && (
            // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys; a click on empty space clears the selection, as Escape on a row does (#9723)
            <div
              ref={listRef}
              className="services-sidebar__list"
              data-testid="services-list"
              role="tree"
              aria-label={t("service.list")}
              aria-multiselectable="true"
              onKeyDown={onListKeyDown}
              onClick={listSelection.selection.handleAreaClick}
            >
              <ServiceRowRunsContext.Provider value={rowRuns}>
                <ReorderList
                  type={SERVICE_REORDER_TYPE.tunnel}
                  items={tunnels}
                  onReorder={(move) => void reorderTunnels(move.oldIndex, move.newIndex)}
                  onDrop={(event) => folderTree.onDrop(event) || tree.onDrop(event)}
                  previewTypes={[SERVICE_REORDER_TYPE.fileServer, SERVICE_FOLDER_DRAG_TYPE]}
                  nameOf={(id) =>
                    tunnels.find((item) => item.id === id)?.name ??
                    servers.find((item) => item.id === id)?.name ??
                    [...folderTree.folders.tunnel, ...folderTree.folders.fileServer].find(
                      (folder) => id.endsWith(`:${folder.id}`)
                    )?.name ??
                    id
                  }
                >
                  {rows.map((row, index) => {
                    // A header has no row keys; a service row takes them with `getRowProps`.
                    const { ref, "aria-keyshortcuts": _rowKeys, ...item } = nav.getItemProps(index);
                    const key = serviceRowKey(row);
                    switch (row.type) {
                      case "group":
                        return (
                          <div key={key} role="none">
                            <GroupHeader
                              row={row}
                              countsAbove={showCounts && row.models.length === models.length}
                              onToggle={() => toggleGroup(row.id)}
                              rowRef={ref}
                              rowProps={item}
                            />
                            {/* "3 selected · Clear" under the header of the group
                                the selection is in, as Automations puts it (#9818). */}
                            {selectionGroup === row.kind && (
                              <SelectionCountLine
                                count={listSelection.count}
                                onClear={clearSelection}
                                noun="services"
                                testIdPrefix="service-selection"
                                inTree
                              />
                            )}
                            {creatingIn?.kind === row.kind && creatingIn.parentId === null && (
                              <InlineFolderInput
                                depth={0}
                                validate={(name) => folderRename[row.kind].validateNew(null, name)}
                                onConfirm={(name) => {
                                  setCreatingIn(undefined);
                                  void folderTree.actions[row.kind].add(name, null);
                                }}
                                onCancel={() => setCreatingIn(undefined)}
                              />
                            )}
                          </div>
                        );
                      case "folder":
                        return (
                          <ServiceFolderNode
                            key={key}
                            row={row}
                            query={query}
                            siblingNames={serviceNames}
                            rowProps={{ ...nav.getItemProps(index), "aria-level": 2 + row.depth }}
                            rename={folderRename[row.kind]}
                            moves={folderTree.moves[row.kind]}
                            creating={
                              creatingIn?.kind === row.kind && creatingIn.parentId === row.folder.id
                            }
                            setCreatingIn={(parentId) =>
                              setCreatingIn(
                                parentId === undefined ? undefined : { kind: row.kind, parentId }
                              )
                            }
                            onCreate={(name) =>
                              void folderTree.actions[row.kind].add(name, row.folder.id)
                            }
                            onToggle={(subtree) =>
                              folderTree.toggle(row.kind, row.folder.id, subtree)
                            }
                            onSortByName={() =>
                              folderTree.actions[row.kind].sortByName(row.folder.id)
                            }
                            onDelete={() => requestFolderDelete(row.kind, row.folder.id)}
                            newEntries={groupOfKind(groups, row.kind).entries}
                            newOffReason={offReason(KIND_STORE[row.kind])}
                          />
                        );
                      case "agent":
                        return (
                          <AgentHeader
                            key={key}
                            row={row}
                            onToggle={() => toggleGroup(row.id)}
                            onConnect={async () => {
                              await connectAgent(row.agentId);
                            }}
                            onKeepAll={keepAll}
                            rowProps={{ ref, ...item, "aria-level": 2 }}
                          />
                        );
                      case "service": {
                        const level = serviceRowLevel(row);
                        const { kind, id, name } = row.entry.model;
                        // An offline agent's service stays under its line: no folders.
                        const folders = row.inAgent === undefined ? folderTree.targets[kind] : [];
                        const place: ServiceRowPlace = {
                          canMove: (delta) => tree.canMove(row, delta),
                          onMove: (delta) => tree.move(row, delta),
                          folderId: row.folderId ?? null,
                          ...(folders.length > 0
                            ? {
                                folderTargets: folders,
                                onMoveToFolder: (folderId: string | null) =>
                                  folderTree.actions[kind].moveItemsToFolder([id], folderId),
                              }
                            : {}),
                        };
                        const props = {
                          rowProps: { ...nav.getRowProps(index), "aria-level": level },
                          place: row.entry.parentId === undefined ? place : undefined,
                          siblingNames: serviceNames,
                          searchHit: searchHit(serviceSearchFields(row.entry), query),
                          onRename: () => renaming.start(serviceItemKey(kind, id)),
                          rename: renaming.fieldFor(serviceItemKey(kind, id), name),
                          justSaved: justSaved?.id === serviceItemKey(kind, id),
                          bulk: bulk.bulkOf(kind, id),
                        };
                        const renamingThis = props.rename !== undefined;
                        return (
                          <div key={key} role="none">
                            <ServiceReorderRow row={row} disabled={renamingThis}>
                              {(reorder) =>
                                renderServiceItem(row, { ...props, reorder }, itemSources)
                              }
                            </ServiceReorderRow>
                          </div>
                        );
                      }
                    }
                  })}
                </ReorderList>
              </ServiceRowRunsContext.Provider>
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        {...lifecycle.dialogProps}
        variant="danger"
        confirmVariant="danger"
        testIdBase="confirm-service-lifecycle"
        data-testid="confirm-service-lifecycle-dialog"
      />
      {tunnelActions.deleteDialog}
      {serverActions.deleteDialog}
      {folderTree.deleteDialog}
    </div>
  );
}
