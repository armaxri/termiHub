import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import { FolderPlus, Play, Plus, Server } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { ServiceCounts, type ServiceRowPlace } from "@/components/ServiceListItem";
import { ReorderList } from "@/components/ui/ReorderList";
import type { ReorderRow } from "@/hooks/useListReorder";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { folderTreeMenuEntries } from "@/components/Sidebar/FolderTreeMenu";
import { InlineFolderInput } from "@/components/Sidebar/InlineFolderInput";
import { handleFolderTreeKey, type FolderTreeKeyNode } from "@/hooks/folderTreeKeys";
import { useFolderRename } from "@/hooks/useFolderRename";
import { reorderShortcutDelta } from "@/hooks/useListReorder";
import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import {
  Button,
  ConfirmDialog,
  MenuItem,
  SidebarEmptyState,
  SidebarSearch,
  StopIcon,
  rowClassName,
  toast,
  Tooltip,
} from "@/components/ui";
import type { InlineRenameInputProps, ToolbarMenuEntry } from "@/components/ui";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { TreeListRow, TreeRowMark, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { failingGlyph, failureGlyph, wordMark } from "@/components/Sidebar/wordMark";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { localKeyShortcut } from "@/services/localKeys";
import { fireAndForget } from "@/utils/frontendLog";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useJustSavedRowOf } from "@/hooks/useJustSavedRow";
import { serviceItemKey } from "@/store/savedRows";
import { useServiceLifecycleConfirm } from "@/hooks/useServiceLifecycleConfirm";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import {
  offlineAgentOf,
  serviceCounts,
  serviceOnlyLabel,
  serviceProblems,
  serviceRunningLabel,
  type ServiceHealth,
  type ServiceKind,
  type ServiceModel,
} from "@/utils/serviceModel";
import {
  activeFilter,
  agentGroupId,
  agentOfGroupId,
  serviceRowKey,
  serviceRowLevel,
  serviceRows,
  serviceSearchFields,
  standaloneServiceNames,
  type AgentRow,
  type GroupRow,
  type ServiceRow,
} from "@/utils/serviceRows";
import { ServiceFolderNode } from "./ServiceFolderNode";
import { useServiceFolders } from "./useServiceFolders";
import { findCompanion, isCompanionRedundant } from "@/utils/tunnelChain";
import { EmbeddedServerItem } from "./EmbeddedServerItem";
import { newServiceGroups, type NewServiceEntry } from "./newServiceEntries";
import { GROUP_LABEL, pairStatusOf, useServiceEntries } from "./useServiceEntries";
import { keepEmbeddedServerRunning } from "@/services/embeddedServerApi";
import { useServicesView } from "./servicesView";
import { TunnelListItem } from "./TunnelListItem";
import { ServiceReorderRow } from "./ServiceReorderRow";
import { SERVICE_REORDER_TYPE, useServiceTree } from "./useServiceTree";
import { SERVICE_FOLDER_DRAG_TYPE } from "./useServiceFolders";
import { useFileServerActions } from "./useFileServerActions";
import { useTunnelActions } from "./useTunnelActions";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { rowTooltip } from "@/utils/rowTooltip";
import {
  matchCountLabel,
  searchCountLabel,
  searchHit,
  type SearchHit,
} from "@/utils/searchHighlight";
import "./ServicesSidebar.css";

/** Prefix of a Services group's id in the sidebar sections store. */
const GROUP_SECTION = "services.group.";
/** Prefix of an offline agent's section in the sidebar sections store (#9279). */
const AGENT_SECTION = "services.agent.";

/** The sidebar sections key of a Services group or agent section, by its row id. */
export function serviceSectionKey(id: string): string {
  const agentId = agentOfGroupId(id);
  return agentId === undefined ? `${GROUP_SECTION}${id}` : `${AGENT_SECTION}${agentId}`;
}

/** The row id of a sidebar sections key of Services, else none. */
function serviceGroupIdOf(key: string): string | undefined {
  if (key.startsWith(GROUP_SECTION)) return key.slice(GROUP_SECTION.length);
  if (key.startsWith(AGENT_SECTION)) return agentGroupId(key.slice(AGENT_SECTION.length));
  return undefined;
}

/**
 * The Services sidebar (#6028): every SSH tunnel and file server in one list, to
 * find, run, change and make one. It replaces the SSH tunnels and the file
 * servers' sidebar.
 *
 * Two groups in a fixed order; in each the rows that need a look come first, and
 * those of an offline agent stand under one line of it at the group's end, which
 * opens and closes as a group does (#9279). While the pointer or the
 * focus is in the list, no row changes its place.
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

  // Which groups and agent sections are closed lives in the one sidebar
  // sections store (#7904, #9279).
  const choices = useSidebarSections((s) => s.choices);
  const setSectionOpen = useSidebarSections((s) => s.setOpen);
  const closed = useMemo(
    () =>
      new Set(
        Object.entries(choices).flatMap(([key, choice]) => {
          const id = choice.open ? undefined : serviceGroupIdOf(key);
          return id === undefined ? [] : [id];
        })
      ),
    [choices]
  );
  const toggleGroup = useCallback(
    (id: string) => setSectionOpen(serviceSectionKey(id), closed.has(id)),
    [closed, setSectionOpen]
  );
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
  const { held, holdProps, show: keepShown } = useHeldOrder();
  const rows = useMemo(
    () =>
      serviceRows({
        entries,
        query,
        only,
        closed,
        held,
        folders: folderTree.folders,
        hiddenFolders: folderTree.hidden,
      }),
    [entries, query, only, closed, held, folderTree.folders, folderTree.hidden]
  );
  // The group lines and the status bar say how many run, so the counts above
  // the list do not say it a third time (#6320, #6342): they are the problems
  // that need a look, and pressing one shows only those rows. "Running" stays
  // only while it is the filter, to turn it off.
  const counts = serviceCounts(models).filter(
    (count) => count.id !== "running" || filter === "running"
  );
  const showCounts = !searching && counts.length > 0;
  useEffect(() => keepShown(rows.map(serviceRowKey)), [rows, keepShown]);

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
            <ServiceCounts
              counts={counts}
              only={filter}
              onOnly={setOnly}
              data-testid="services-counts"
            />
          )}
          {filter !== null && rows.length > 0 && (
            <div className="services-sidebar__shown" data-testid="services-shown">
              <span>{serviceOnlyLabel(filter, models)}</span>
              <button
                type="button"
                className="service-row__next"
                onClick={() => setOnly(null)}
                data-testid="services-show-all"
              >
                {t("service.only.all")}
              </button>
            </div>
          )}
          {rows.length > 0 && (
            // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys
            <div
              className="services-sidebar__list"
              data-testid="services-list"
              role="tree"
              aria-label={t("service.list")}
              onKeyDown={onListKeyDown}
              {...holdProps}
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

interface RowProps {
  rowRef: (el: HTMLElement | null) => void;
  rowProps: React.HTMLAttributes<HTMLElement>;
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

/** A row as the shared folder keys see it (#9278). */
function folderKeyNode(row: ServiceRow): FolderTreeKeyNode {
  if (row.type === "folder") {
    const { folder, depth, isExpanded, hasChildren, parentId } = row;
    return { id: folder.id, kind: "folder", depth, isExpanded, hasChildren, parentId };
  }
  const service = row.type === "service";
  return {
    id: serviceRowKey(row),
    kind: "item",
    depth: service ? (row.depth ?? 0) : 0,
    isExpanded: false,
    hasChildren: false,
    parentId: service ? (row.folderId ?? null) : null,
  };
}

function rowLabel(row: ServiceRow): string {
  switch (row.type) {
    case "group":
      return t(GROUP_LABEL[row.kind]);
    case "agent":
      return row.name;
    case "folder":
      return row.folder.name;
    case "service":
      return row.entry.model.name;
  }
}

/**
 * The order on screen while the pointer or the focus is in the list, else none:
 * problems move to the top only when nobody is about to press a row.
 */
function useHeldOrder() {
  const shown = useRef<readonly string[]>([]);
  const [held, setHeld] = useState<readonly string[] | null>(null);
  const inside = useRef({ pointer: false, focus: false });
  const update = useCallback((part: Partial<typeof inside.current>) => {
    inside.current = { ...inside.current, ...part };
    const hold = inside.current.pointer || inside.current.focus;
    setHeld((now) => (hold ? (now ?? shown.current) : null));
  }, []);
  const show = useCallback((keys: readonly string[]) => {
    shown.current = keys;
  }, []);
  const holdProps = useMemo(
    () => ({
      onPointerEnter: () => update({ pointer: true }),
      onPointerLeave: () => update({ pointer: false }),
      onFocus: () => update({ focus: true }),
      onBlur: (e: React.FocusEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget)) update({ focus: false });
      },
    }),
    [update]
  );
  return { held, holdProps, show };
}

interface GroupHeaderProps extends RowProps {
  row: GroupRow;
  onToggle: () => void;
  /**
   * The counts above the list say how many of this group run: it holds every
   * service, so the line does not say it twice.
   */
  countsAbove?: boolean;
}

/** How many problems the line of a group names; the rest is in its tooltip. */
const NAMED_PROBLEMS = 2;

/**
 * The line of a group: its name, and what is wrong in it, also while it is
 * closed (#6076). How many run is said when nothing is wrong, else in the tooltip;
 * not when the counts above the list already say it for the same services.
 */
function GroupHeader({ row, onToggle, countsAbove = false, rowRef, rowProps }: GroupHeaderProps) {
  const running = serviceRunningLabel(row.models);
  const problems = serviceProblems(row.models);
  const testId = `service-group-${row.kind === "tunnel" ? "tunnels" : "file-servers"}`;
  return (
    <SidebarSectionHeader
      title={t(GROUP_LABEL[row.kind])}
      hint={[running, ...problems.map(({ label }) => label)].join(" · ")}
      collapse={{
        expanded: row.open,
        onToggle,
        controls: `services-group-${row.kind}`,
        testId,
      }}
      treeItem={{ ref: rowRef, props: rowProps }}
      className={`${rowClassName()} services-sidebar__group`}
      actions={
        row.shown !== undefined ? (
          <GroupCounts
            parts={[
              {
                id: "shown",
                // The one search count (#8578), per group while searching.
                label: matchCountLabel(row.shown),
              },
            ]}
          />
        ) : problems.length === 0 || countsAbove ? (
          // The counts above say it all, once (#6320, #6326).
          <GroupCounts parts={countsAbove ? [] : [{ id: "running", label: running }]} />
        ) : (
          <GroupCounts parts={problems.slice(0, NAMED_PROBLEMS)} problem />
        )
      }
    />
  );
}

interface GroupCountsProps {
  parts: readonly { id: string; label: string }[];
  /** The parts are problems ("1 error"), not how many run or are shown. */
  problem?: boolean;
}

/**
 * The counts on a group's line (#8501): whole parts only. Where the line is
 * too narrow, the parts that do not fit drop out whole, from the end (the chips
 * above and the line's tooltip still say them); none is ever cut mid-word.
 */
function GroupCounts({ parts, problem = false }: GroupCountsProps) {
  return (
    <span className="services-sidebar__group-count">
      {/* An empty first item: a part that does not fit wraps out of sight. */}
      <span className="services-sidebar__count-lead" aria-hidden="true" />
      {parts.map(({ id, label }, index) => (
        <span
          key={id}
          className={[
            "services-sidebar__count-part",
            problem && `services-sidebar__problem services-sidebar__problem--${id}`,
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {index > 0 && <span className="services-sidebar__count-sep">{" · "}</span>}
          {/* The failure glyph its rows draw, decorative beside its words (#8419). */}
          {id === "error" && failureGlyph("services-sidebar__problem-dot")}
          {/* Its rows' warning triangle, for one that runs but fails (#8499). */}
          {id === "failing" && failingGlyph("services-sidebar__problem-dot")}
          {label}
        </span>
      ))}
    </span>
  );
}

/** "4 tunnels and 1 file server". */
function servicesText(models: readonly ServiceModel[]): string {
  const count = (kind: ServiceKind) => models.filter((model) => model.kind === kind).length;
  const tunnels = count("tunnel");
  const servers = count("fileServer");
  const tunnelsText =
    tunnels === 1
      ? t("service.agent.tunnel")
      : tf("service.agent.tunnels", { count: String(tunnels) });
  const serversText =
    servers === 1
      ? t("service.agent.server")
      : tf("service.agent.servers", { count: String(servers) });
  if (servers === 0) return tunnelsText;
  if (tunnels === 0) return serversText;
  return tf("service.agent.both", { tunnels: tunnelsText, servers: serversText });
}

/**
 * The short line under an offline agent's name (#6888): what its services do
 * while it is offline, said once. Waiting rows say "Waiting for agent" on their
 * own; only when every one waits is that the line.
 */
function agentNote(own: readonly ServiceModel[], pending: boolean): string {
  if (pending) return t("service.agent.note.stopping");
  if (own.every((model) => model.state === "waiting")) return t("service.agent.note.waiting");
  return t("service.agent.note.unknown");
}

/** The tooltip of an offline agent's line: which of its services do what (#6888). */
function agentTooltip(own: readonly ServiceModel[], pending: boolean): string[] {
  if (pending) return [tf("service.agent.tip.stopping", { services: servicesText(own) })];
  const waiting = own.filter((model) => model.state === "waiting");
  const others = own.filter((model) => model.state !== "waiting");
  return [
    ...(waiting.length > 0
      ? [tf("service.agent.tip.waiting", { services: servicesText(waiting) })]
      : []),
    ...(others.length > 0
      ? [tf("service.agent.tip.unknown", { services: servicesText(others) })]
      : []),
  ];
}

/**
 * The offline agent line's tooltip under its name (#6888, #8199), the shared
 * recipe: what its "Offline" mark says, then what its services do while it is
 * gone and which of them do what.
 */
export function agentHeaderTooltip(own: readonly ServiceModel[], pending: boolean): string[] {
  return rowTooltip({
    state: wordMark("treeRow.mark.offline", agentCount(own.length)).text,
    facts: [agentNote(own, pending), ...agentTooltip(own, pending)],
  });
}

/** "1 service", "5 services". */
function agentCount(count: number): string {
  return count === 1
    ? t("service.agent.count.one")
    : tf("service.agent.count", { count: String(count) });
}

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
function AgentHeader({ row, onToggle, onConnect, onKeepAll, rowProps }: AgentHeaderProps) {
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

/** "Reach something through a server" with an example and the technical name. */
function NewEntryLabel({ entry }: { entry: NewServiceEntry }) {
  return (
    <span className="services-sidebar__new-entry">
      <span>{entry.label}</span>
      <span className="services-sidebar__technical">
        {entry.example && <span>{entry.example} </span>}
        <span>{entry.technical}</span>
      </span>
    </span>
  );
}

/** What a service is, and what one through SSH needs while there is none. */
function EmptyText({ noConnection }: { noConnection: boolean }) {
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  return (
    <>
      {t("service.empty.text")}
      {noConnection && (
        <>
          {" "}
          {t("service.empty.noConnection")}{" "}
          <button
            type="button"
            className="service-row__next"
            onClick={() => openConnectionEditorTab("new")}
            data-testid="services-empty-connection"
          >
            {t("service.empty.newConnection")}
          </button>
        </>
      )}
    </>
  );
}

/** The entries of the New menu as buttons, for a list without rows. */
function NewButtons({ groups }: { groups: ReturnType<typeof newServiceGroups> }) {
  return (
    <div className="services-sidebar__start">
      {groups.map((group) => (
        <div key={group.id} className="services-sidebar__start-group">
          <span className="services-sidebar__start-label">{group.label}</span>
          {group.entries.map((entry) => (
            <Button
              key={entry.id}
              variant="secondary"
              fullWidth
              className="services-sidebar__start-button"
              icon={<entry.icon size={ICON_SIZE.sm} />}
              onClick={entry.open}
              data-testid={`services-empty-${entry.id}`}
            >
              <NewEntryLabel entry={entry} />
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
}
