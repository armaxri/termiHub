import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import { FolderPlus, Plus } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { ServiceRowPlace } from "@/components/ServiceListItem";
import { ReorderList } from "@/components/ui/ReorderList";
import type { ReorderRow } from "@/hooks/useListReorder";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { folderTreeMenuEntries } from "@/components/Sidebar/FolderTreeMenu";
import { InlineFolderInput } from "@/components/Sidebar/InlineFolderInput";
import { handleFolderTreeKey } from "@/hooks/folderTreeKeys";
import { useFolderRename } from "@/hooks/useFolderRename";
import { reorderShortcutDelta } from "@/hooks/useListReorder";
import {
  ConfirmDialog,
  SidebarEmptyState,
  SidebarSearch,
  ShowOnlyChips,
  ShowOnlyShown,
  StopIcon,
  toast,
} from "@/components/ui";
import type { InlineRenameInputProps, ToolbarMenuEntry } from "@/components/ui";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import type { TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useJustSavedRowOf } from "@/hooks/useJustSavedRow";
import { serviceItemKey } from "@/store/savedRows";
import { useServiceLifecycleConfirm } from "@/hooks/useServiceLifecycleConfirm";
import { t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import {
  serviceCounts,
  serviceOnlyLabel,
  type ServiceHealth,
  type ServiceKind,
  type ServiceModel,
} from "@/utils/serviceModel";
import {
  activeFilter,
  serviceRowKey,
  serviceRowLevel,
  serviceRows,
  serviceSearchFields,
  standaloneServiceNames,
  type ServiceRow,
} from "@/utils/serviceRows";
import { ServiceFolderNode } from "./ServiceFolderNode";
import { useServiceFolders } from "./useServiceFolders";
import { findCompanion, isCompanionRedundant } from "@/utils/tunnelChain";
import { EmbeddedServerItem } from "./EmbeddedServerItem";
import { newServiceGroups } from "./newServiceEntries";
import { pairStatusOf, useServiceEntries } from "./useServiceEntries";
import { keepEmbeddedServerRunning } from "@/services/embeddedServerApi";
import { useServicesView } from "./servicesView";
import { TunnelListItem } from "./TunnelListItem";
import { ServiceReorderRow } from "./ServiceReorderRow";
import { SERVICE_REORDER_TYPE, useServiceTree } from "./useServiceTree";
import { SERVICE_FOLDER_DRAG_TYPE } from "./useServiceFolders";
import { useFileServerActions } from "./useFileServerActions";
import { useTunnelActions } from "./useTunnelActions";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { searchCountLabel, searchHit, type SearchHit } from "@/utils/searchHighlight";
import { AgentHeader } from "./AgentHeader";
import { GroupHeader } from "./GroupHeader";
import { NewEntryLabel } from "./NewEntryLabel";
import { NewButtons } from "./NewServiceButtons";
import { rowLabel, folderKeyNode } from "./serviceRowNav";
import { useServiceGroupSections } from "./serviceSections";
import { EmptyText } from "./ServicesEmptyText";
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
  const lifecycle = useServiceLifecycleConfirm();
  const tunnelActions = useTunnelActions(modelOf, lifecycle.request);
  const serverActions = useFileServerActions(modelOf, lifecycle.request);

  const { closed, toggleGroup } = useServiceGroupSections();
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<ServiceHealth | null>(null);

  const filter = activeFilter(entries, only);
  const searching = query.trim() !== "";
  // Each group's folders (#9278): what was asked for shows open, so a search
  // or a chip leaves nothing to open or close.
  const folderTree = useServiceFolders(searching || filter !== null);
  /** Where the new-folder input shows; none while `undefined`. */
  const [creatingIn, setCreatingIn] = useState<
    { kind: ServiceKind; parentId: string | null } | undefined
  >(undefined);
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
  // A folder's inline name, the one every folder tree has (#9278).
  const folderIndex = (id: string) =>
    rows.findIndex((row) => row.type === "folder" && row.folder.id === id);
  const tunnelFolderRename = useFolderRename({
    folders: folderTree.folders.tunnel,
    updateFolder: folderTree.actions.tunnel.update,
    getNodeIndex: folderIndex,
    focusRow: (index) => nav.focusRow(index),
  });
  const serverFolderRename = useFolderRename({
    folders: folderTree.folders.fileServer,
    updateFolder: folderTree.actions.fileServer.update,
    getNodeIndex: folderIndex,
    focusRow: (index) => nav.focusRow(index),
  });
  const folderRename = { tunnel: tunnelFolderRename, fileServer: serverFolderRename };
  /** Show the new-folder input in a group (its top, or a folder), opening what holds it. */
  const startNewFolder = (kind: ServiceKind, parentId: string | null = null) => {
    setQuery("");
    setOnly(null);
    if (closed.has(kind)) toggleGroup(kind);
    setCreatingIn({ kind, parentId });
  };
  // The user's order within each group (#9278): drag, the move keys and the
  // menu's Move up / down, as in every list with a user order.
  const tree = useServiceTree(rows);
  const nav = useFlatRovingNav<ServiceRow, HTMLElement>(rows, rowLabel, activate, {
    onRename: (row) => {
      if (row.type === "service")
        renaming.start(serviceItemKey(row.entry.model.kind, row.entry.model.id));
      if (row.type === "folder") folderRename[row.kind].start(row.folder.id);
    },
    onDelete: (row) => {
      if (row.type === "folder") folderTree.requestDelete(row.kind, row.folder.id);
    },
    onMove: (row, delta) => {
      if (row.type === "service") tree.move(row, delta);
    },
  });
  // A moved folder keeps focus by its id: its rows move with it (#9278).
  const refocusFolderRef = useRef<string | null>(null);
  useEffect(() => {
    const id = refocusFolderRef.current;
    if (id === null) return;
    const index = folderIndex(id);
    if (index < 0) return;
    refocusFolderRef.current = null;
    nav.focusRow(index);
  });
  /** The folder keys of every folder tree, then the list's own (#9278). */
  const onListKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    const index = Number(target.dataset?.rovingIndex);
    const row = target.getAttribute("role") === "treeitem" ? rows[index] : undefined;
    const inFolder = row?.type === "folder" || (row?.type === "service" && Boolean(row.folderId));
    if (row && e.currentTarget.contains(target) && inFolder) {
      const nodes = rows.map(folderKeyNode);
      const toggleFolder = (id: string) => {
        const folder = rows.find((r) => r.type === "folder" && r.folder.id === id);
        if (folder?.type === "folder") folderTree.toggle(folder.kind, id);
      };
      if (handleFolderTreeKey(e, { nodes, index, toggleFolder, focusRow: nav.focusRow })) return;
      const delta = row.type === "folder" ? reorderShortcutDelta(e) : null;
      if (row.type === "folder" && delta !== null) {
        e.preventDefault();
        e.stopPropagation();
        refocusFolderRef.current = row.folder.id;
        folderTree.moves[row.kind].moveBy(row.folder.id, delta);
        return;
      }
    }
    nav.onKeyDown(e);
  };

  const noConnection = !context.connections.some(({ config }) => config.type === "ssh");
  const groups = useMemo(() => newServiceGroups(), []);
  const stopTunnel = useAppStore((s) => s.stopTunnel);
  const stopEmbeddedServer = useAppStore((s) => s.stopEmbeddedServer);
  // What Stop all stops: what runs, starts or waits (#6028, slice 11).
  const stoppable = models.filter(({ actions }) =>
    actions.some(({ id }) => id === "stop" || id === "stopWaiting")
  );
  const setOpenConnections = useServicesView((s) => s.setOpenConnections);
  // It says how many stop and who it cuts off, and asks whenever two or
  // more run (#6117, #7875).
  // A hop is named after its parent, as the Quit dialog names it (#8789).
  const standaloneNames = standaloneServiceNames(entries);
  // A hop draws the link in its row, as in the Quit dialog (#9040).
  const hops = new Set(entries.flatMap(({ model, parentId }) => (parentId ? [model.id] : [])));
  const stopAll = (): void | Promise<void> =>
    lifecycle.requestStopAll(
      stoppable.map((model) => ({
        ...model,
        name: standaloneNames.get(model.id) ?? model.name,
        hop: hops.has(model.id),
      })),
      () =>
        Promise.all(
          stoppable.map(({ kind, id }) =>
            kind === "tunnel" ? stopTunnel(id) : stopEmbeddedServer(id)
          )
        ).then(
          () => undefined,
          (err: unknown) => void toast.failure({ title: t("service.stopAll.failed"), reason: err })
        )
    );
  // A Stop all asked for elsewhere, e.g. by its shortcut (#6028, slice 6).
  const stopAllRequested = useServicesView((s) => s.stopAllRequested);
  const takeStopAll = useServicesView((s) => s.takeStopAll);
  const stopAllNow = useRef(stopAll);
  stopAllNow.current = stopAll;
  useEffect(() => {
    if (!stopAllRequested) return;
    takeStopAll();
    void stopAllNow.current();
  }, [stopAllRequested, takeStopAll]);
  const keepTunnelRunning = useAppStore((s) => s.keepTunnelRunning);
  /** Take back every stop that an offline agent has not got. */
  const keepAll = useCallback(
    (models: readonly ServiceModel[]) =>
      Promise.all(
        models.map(({ kind, id }) =>
          kind === "tunnel" ? keepTunnelRunning(id) : keepEmbeddedServerRunning(id)
        )
      ).then(
        () => undefined,
        (err: unknown) => void toast.failure({ title: t("service.agent.keepFailed"), reason: err })
      ),
    [keepTunnelRunning]
  );
  const menu: ToolbarMenuEntry[] = [
    ...groups.flatMap(({ id, label, entries: items }): ToolbarMenuEntry[] => [
      { type: "label", id: `label-${id}`, label },
      ...items.map((entry) => ({
        id: entry.id,
        label: <NewEntryLabel entry={entry} />,
        icon: <entry.icon size={ICON_SIZE.sm} />,
        onSelect: entry.open,
        testId: `service-new-${entry.id}`,
      })),
    ]),
    // A folder of each group (#9278), as every foldered list's New has one.
    { type: "label", id: "label-folder", label: t("service.new.group.folder") },
    ...(["tunnel", "fileServer"] as const).map((kind) => ({
      id: `folder-${kind}`,
      label: t(kind === "tunnel" ? "service.new.folder.tunnel" : "service.new.folder.fileServer"),
      icon: <FolderPlus size={ICON_SIZE.sm} />,
      onSelect: () => startNewFolder(kind),
      // The name field opens once the menu has closed, or its focus return
      // would blur and so cancel it (#5323).
      afterClose: true,
      testId: `service-new-folder-${kind}`,
    })),
  ];

  const tunnelRow = (row: ServiceRow & { type: "service" }, props: ServiceRowProps) => {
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
  };

  const serverRow = (row: ServiceRow & { type: "service" }, props: ServiceRowProps) => {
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
            menu,
          },
          {
            id: "stop-all",
            label: t("service.stopAll"),
            icon: <StopIcon size={ICON_SIZE.sm} />,
            disabled: stoppable.length === 0,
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
        menuEntries={folderTreeMenuEntries({
          testIdPrefix: "services-list",
          hasFolders: folderTree.folders.tunnel.length + folderTree.folders.fileServer.length > 0,
          onCollapseAll: () => {
            setQuery("");
            folderTree.setAllExpanded(false);
          },
          onExpandAll: () => {
            setQuery("");
            folderTree.setAllExpanded(true);
          },
          onSortByName: folderTree.sortTopByName,
        })}
        overflowLabel={t("service.more")}
        overflowTestId="services-more"
      />
      {entries.length === 0 ? (
        // The first step is a choice of kind, so the kinds stand in for the
        // one primary button (#6579).
        <SidebarEmptyState
          icon={MEANING_ICONS.service}
          title={t("service.empty.title")}
          purpose={<EmptyText noConnection={noConnection} />}
          choices={<NewButtons groups={groups} />}
          data-testid="services-empty"
        />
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
          {rows.length > 0 && (
            // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys
            <div
              className="services-sidebar__list"
              data-testid="services-list"
              role="tree"
              aria-label={t("service.list")}
              onKeyDown={onListKeyDown}
            >
              <ReorderList
                type={SERVICE_REORDER_TYPE.tunnel}
                items={tunnels}
                onReorder={(move) => void reorderTunnels(move.oldIndex, move.newIndex)}
                onDrop={(event) => folderTree.onDrop(event) || tree.onDrop(event)}
                previewTypes={[SERVICE_REORDER_TYPE.fileServer, SERVICE_FOLDER_DRAG_TYPE]}
                nameOf={(id) =>
                  tunnels.find((item) => item.id === id)?.name ??
                  servers.find((item) => item.id === id)?.name ??
                  [...folderTree.folders.tunnel, ...folderTree.folders.fileServer].find((folder) =>
                    id.endsWith(`:${folder.id}`)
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
                          onDelete={() => folderTree.requestDelete(row.kind, row.folder.id)}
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
                      };
                      const renamingThis = props.rename !== undefined;
                      return (
                        <div key={key} role="none">
                          <ServiceReorderRow row={row} disabled={renamingThis}>
                            {(reorder) =>
                              row.entry.model.kind === "tunnel"
                                ? tunnelRow(row, { ...props, reorder })
                                : serverRow(row, { ...props, reorder })
                            }
                          </ServiceReorderRow>
                        </div>
                      );
                    }
                  }
                })}
              </ReorderList>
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

/** A service row's list wiring: the shared tree row's roving props (#8114). */
interface ServiceRowProps {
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
}
