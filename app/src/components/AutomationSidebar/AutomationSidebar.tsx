import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type React from "react";
import {
  ArrowDownUp,
  CircleDot,
  FolderPlus,
  Keyboard,
  ListPlus,
  Plus,
  Square,
  Zap,
} from "lucide-react";
import { getActiveTab, useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { SidebarEmptyState, SidebarNoResults, SidebarSearch, toast } from "@/components/ui";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import { RunTargetsDialog } from "@/components/Automations/RunTargetsDialog";
import { usedBy } from "@/utils/automationUses";
import { useScheduleLabels } from "@/components/Schedules/useScheduleLabels";
import { SchedulesSection } from "@/components/Schedules";
import { WorkflowRunOutput } from "@/components/WorkflowSidebar/WorkflowRunOutput";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { hiddenAutomations } from "@/store/hiddenWhileDeleting";
import { itemId, useWithoutHidden } from "@/utils/undoableDelete";
import { useLocalProcessSwitches } from "@/hooks/useExperimentalFeatures";
import { useElementWidth } from "@/hooks/useElementWidth";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useSiblingNames } from "@/hooks/useSiblingNames";

import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { t, tf } from "@/i18n/catalog";
import type { Automation } from "@/types/generated/Automation";
import { runBlockedReason } from "@/utils/runBlocked";
import { AUTOMATION_JUST_SAVED_MS, AutomationRow } from "./AutomationRow";
import { reorderShortcutDelta } from "@/hooks/useListReorder";
import { ReorderList } from "@/components/ui/ReorderList";
import { handleFolderTreeKey } from "@/hooks/folderTreeKeys";
import { useFolderRename } from "@/hooks/useFolderRename";
import { hiddenAutomationFolders } from "@/store/hiddenWhileDeleting";
import { EmptyFolderHint } from "@/components/Sidebar/EmptyFolderHint";
import { FolderTreeMenu } from "@/components/Sidebar/FolderTreeMenu";
import { InlineFolderInput } from "@/components/Sidebar/InlineFolderInput";
import { folderDeleteDetails } from "@/components/Sidebar/folderDeleteMessage";
import { itemCountsByFolder } from "@/utils/folderTree";
import { AutomationFolderRow } from "./AutomationFolderRow";
import { AutomationTreeRoot } from "./AutomationTreeRoot";
import {
  AUTOMATION_FOLDER_DRAG_TYPE,
  AUTOMATION_REORDER_TYPE,
  useAutomationTree,
  type AutomationTreeNode,
} from "./useAutomationTree";
import type { AutomationRowActions } from "./AutomationRowMenu";
import { HistorySection } from "./HistorySection";
import { nextScheduledRun, summarizeRuns, triggerState } from "./automationRowInfo";
import { useAutomationSections } from "./automationSections";
import { useAutomationEditors } from "./useAutomationEditors";
import { useAutomationFiles } from "@/components/Automations/useAutomationFiles";
import { useRunningAutomations } from "./useRunningAutomations";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { IMPORT_AUTOMATIONS_ANCHOR } from "@/components/Settings/settingsAnchors";
import "./AutomationSidebar.css";
import { clock } from "@/utils/clock";

/**
 * Sidebar content width (px) below which the rows' markers drop their words and
 * show as icons: the name, a marker, the switch and Run no longer fit on one
 * line with a readable name under it.
 */
const AUTOMATIONS_COMPACT_WIDTH = 240;

const NO_TARGETS: never[] = [];

/** The row with this test id anywhere in the list (rows sit inside folders, #7907). */
function rowByTestId(list: HTMLElement | null, testId: string): Element | undefined {
  return Array.from(list?.querySelectorAll("[data-testid]") ?? []).find(
    (el) => el.getAttribute("data-testid") === testId
  );
}

/** A tree row's name, for type-ahead. */
const nodeName = (node: AutomationTreeNode) => node.folder?.name ?? node.item?.name ?? "";

/**
 * The Automations sidebar (#5818, slice 6): the one place to find, run and
 * create an automation. It replaces the Macros and Workflows sidebars.
 *
 * Toolbar: New (step by step, typed keystrokes, and a link to import and export,
 * which live in the settings) and Record, every one named in text and both
 * in view at every width. The list holds every
 * automation, searchable by name, description and tag; rows show names and
 * state, never settings. Below it, the collapsible Schedules and History
 * sections and the output of a running local process.
 */
export function AutomationSidebar() {
  // A deleted automation is hidden while its delete can be undone (#7909).
  const automations = useWithoutHidden(
    hiddenAutomations,
    useAppStore((s) => s.automations),
    itemId
  );
  const automationRuns = useAppStore((s) => s.automationRuns);
  const runAutomation = useAppStore((s) => s.runAutomation);
  const duplicateAutomation = useAppStore((s) => s.duplicateAutomation);
  const saveAutomation = useAppStore((s) => s.saveAutomationToBackend);
  const deleteAutomationFromBackend = useAppStore((s) => s.deleteAutomationFromBackend);
  const setWorkflowTriggersEnabled = useAppStore((s) => s.setWorkflowTriggersEnabled);
  const cancelWorkflowRun = useAppStore((s) => s.cancelWorkflowRun);
  const cancelMacroPlayback = useAppStore((s) => s.cancelMacroPlayback);
  const openScheduleEditor = useAppStore((s) => s.openScheduleEditor);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const toggleRecording = useAppStore((s) => s.toggleRecording);
  const recordInNewTerminal = useAppStore((s) => s.recordInNewTerminal);
  const recording = useAppStore((s) => s.recording !== null);
  const recordingIntoEditor = useAppStore((s) => s.recording?.intoEditor != null);
  // Where Run types: the active terminal tab's title.
  const runTarget = useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "terminal" ? tab.title || "Terminal" : null;
  });
  const { connections } = useProjectedConnections();
  const connectionName = useMemo(() => {
    const names = new Map(connections.map((c) => [c.id, c.name]));
    return (id: string) => names.get(id);
  }, [connections]);
  const runSummaries = useMemo(() => summarizeRuns(automationRuns), [automationRuns]);
  const running = useRunningAutomations();
  const schedules = useAppStore((s) => s.schedules);
  const { blockedShort } = useScheduleLabels();
  const schedulesPaused = useAppStore((s) => s.schedulesPaused);
  const localSwitches = useLocalProcessSwitches();
  const resolve = useCallback((id: string) => automations.find((a) => a.id === id), [automations]);

  const historyAutomationId = useAutomationSections((s) => s.historyAutomationId);
  const setHistoryAutomationId = useAutomationSections((s) => s.setHistoryAutomationId);
  const showHistoryOf = useAutomationSections((s) => s.showHistoryOf);
  const historyOpen = useAutomationSections((s) => s.historyOpen);
  const setHistoryOpen = useAutomationSections((s) => s.setHistoryOpen);
  const listOpen = useAutomationSections((s) => s.listOpen);
  const setListOpen = useAutomationSections((s) => s.setListOpen);
  const listId = useId();
  const schedulesOpen = useAutomationSections((s) => s.schedulesOpen);
  const setSchedulesOpen = useAutomationSections((s) => s.setSchedulesOpen);

  const [query, setQuery] = useState("");
  // The list is a folder tree (#7907), the one connections have: folders,
  // the user's order within each (#7906), and a search that shows matches
  // inside their folders.
  const allAutomations = useAppStore((s) => s.automations);
  const tree = useAutomationTree(automations, query);
  const { nodes, folders } = tree;
  const filtered = useMemo(() => nodes.flatMap((n) => (n.item ? [n.item] : [])), [nodes]);
  const counts = useMemo(
    () => itemCountsByFolder(folders, tree.automations),
    [folders, tree.automations]
  );
  // The names the list shows side by side: each is cut against them (#6461).
  const automationNames = useSiblingNames(nodes.map((n) => n.folder?.name ?? n.item?.name ?? ""));
  // The search sits above the list's header (#7904); searching a closed list
  // opens it, so the matches show.
  const search = useCallback(
    (value: string) => {
      setQuery(value);
      if (value.trim() !== "" && !useAutomationSections.getState().listOpen) setListOpen(true);
    },
    [setQuery, setListOpen]
  );
  const [rootRef, width] = useElementWidth<HTMLDivElement>();
  const compact = width !== null && width < AUTOMATIONS_COMPACT_WIDTH;

  // The row just saved (from the editor or a recording), marked briefly so the
  // user sees which one changed (#5687). What was saved before is not marked.
  const saved = useAutomationSections((s) => s.saved);
  const [unmarkedSeq, setUnmarkedSeq] = useState(saved?.seq ?? 0);
  const justSaved = saved && saved.seq > unmarkedSeq ? saved : null;
  const scrolledSeq = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();

  // One that starts to wait is in view: somebody has to do something there.
  const waitingIds = [...running]
    .filter(([, targets]) => targets.some((target) => target.waiting))
    .map(([id]) => id)
    .join("\n");
  useEffect(() => {
    if (waitingIds === "") return;
    for (const id of waitingIds.split("\n")) {
      rowByTestId(listRef.current, `automation-item-${id}`)?.scrollIntoView?.({
        block: "nearest",
      });
    }
  }, [waitingIds]);

  const { exportOne } = useAutomationFiles();

  const deletion = useUndoableDelete<{ id: string; name: string }>({
    entity: "automation",
    describe: ({ id, name }) => {
      const uses = usedBy(id, automations, schedules);
      return { name, details: [uses], alwaysAsk: uses !== "" };
    },
    removal: {
      hidden: hiddenAutomations,
      id: ({ id }) => id,
      commit: ({ id }) => deleteAutomationFromBackend(id),
      toastTestId: "automation-delete-undo-toast",
    },
  });
  const requestDelete = deletion.request;

  // Folders (#7907): created, renamed and deleted as connection folders are.
  const addFolder = useAppStore((s) => s.addAutomationFolder);
  const updateFolder = useAppStore((s) => s.updateAutomationFolder);
  const deleteFolder = useAppStore((s) => s.deleteAutomationFolder);
  const sortFolderByName = useAppStore((s) => s.sortAutomationFolderByName);
  const moveAutomationsToFolder = useAppStore((s) => s.moveAutomationsToFolder);
  /** Where the new-folder input shows: `null` = the top level; `undefined` = nowhere. */
  const [creatingIn, setCreatingIn] = useState<string | null | undefined>(undefined);
  const folderDelete = useUndoableDelete<{ id: string }>({
    entity: "folder",
    describe: ({ id }) => ({
      name: folders.find((f) => f.id === id)?.name ?? "",
      details: [folderDeleteDetails(folders, tree.automations, id, "automation")],
    }),
    removal: {
      hidden: hiddenAutomationFolders,
      id: ({ id }) => id,
      commit: ({ id }) => deleteFolder(id),
      toastTestId: "folder-delete-undo-toast",
    },
  });
  const requestFolderDelete = folderDelete.request;

  // "Run on…" (#5818, slice 5): the run picker for one automation.
  const [runOnId, setRunOnId] = useState<string | null>(null);
  const runOnItems = useMemo(() => {
    const automation = automations.find((a) => a.id === runOnId);
    return automation
      ? [{ id: automation.id, name: automation.name, stepCount: automation.steps.length }]
      : [];
  }, [automations, runOnId]);

  const handleRun = useCallback(
    (id: string) => {
      // Without an active terminal there is nothing to type into: ask where.
      if (runTarget === null) setRunOnId(id);
      else void runAutomation(id);
    },
    [runAutomation, runTarget]
  );

  const { edit, newFromAutomation, newFromKeys, newFromSteps } = useAutomationEditors();

  const handleStop = useCallback(
    (id: string) => {
      if (useAppStore.getState().macroPlayback?.macroId === id) cancelMacroPlayback();
      // Everything, so no queued terminal of a fan-out starts (#3418). Only one
      // step-by-step automation runs at a time.
      else cancelWorkflowRun();
    },
    [cancelMacroPlayback, cancelWorkflowRun]
  );

  const handleSetTriggers = useCallback(
    async (id: string, on: boolean) => {
      const name = automations.find((a) => a.id === id)?.name ?? "automation";
      try {
        await setWorkflowTriggersEnabled(id, on);
      } catch (err) {
        toast.failure({ title: tf("automation.triggers.toggleFailed", { name }), reason: err });
      }
    },
    [automations, setWorkflowTriggersEnabled]
  );

  // F2 and the row menu's Rename rename an automation in place (#7908). Names
  // stay apart: imports and the run picker tell automations apart by name.
  const renaming = useInlineRename({
    rename: async (id, name) => {
      const automation = automations.find((a) => a.id === id);
      if (!automation) return;
      try {
        await saveAutomation({ ...automation, name });
      } catch (err) {
        toast.failure({ title: `Couldn't rename “${automation.name}”`, reason: err });
      }
    },
    validate: (id, name) =>
      automations.some((a) => a.id !== id && a.name.toLowerCase() === name.toLowerCase())
        ? `An automation named “${name}” already exists.`
        : null,
    focusRow: (id) => nav.focusRow(nodes.findIndex((n) => n.id === id)),
  });
  const startRename = renaming.start;
  const folderRename = useFolderRename({
    folders,
    updateFolder,
    getNodeIndex: (id) => nodes.findIndex((n) => n.id === id),
    focusRow: (index) => nav.focusRow(index),
  });

  const actions = useMemo<AutomationRowActions>(
    () => ({
      onRun: handleRun,
      onStop: handleStop,
      onRunOn: setRunOnId,
      onEdit: edit,
      onRename: startRename,
      onSchedule: (id) => openScheduleEditor({ action: { kind: "automation", automationId: id } }),
      onShowHistory: showHistoryOf,
      onDuplicate: (id) => {
        const name = automations.find((a) => a.id === id)?.name ?? "automation";
        duplicateAutomation(id).catch((err: unknown) =>
          toast.failure({ title: `Couldn't duplicate “${name}”`, reason: err })
        );
      },
      onUseInNew: newFromAutomation,
      onExport: exportOne,
      onDelete: (id) => {
        const automation = automations.find((a) => a.id === id);
        if (automation) requestDelete({ id: automation.id, name: automation.name });
      },
      onMove: tree.moveItem,
      canMove: tree.canMoveItem,
      folderTargets: tree.folderTargets,
      onMoveToFolder: (id, folderId) => moveAutomationsToFolder([id], folderId),
    }),
    [
      automations,
      tree,
      moveAutomationsToFolder,
      duplicateAutomation,
      edit,
      exportOne,
      handleRun,
      handleStop,
      newFromAutomation,
      openScheduleEditor,
      requestDelete,
      startRename,
      showHistoryOf,
    ]
  );

  // Unmark the saved row once its highlight has played out (#5687).
  useEffect(() => {
    if (!justSaved) return;
    const timer = clock.setTimeout(() => setUnmarkedSeq(justSaved.seq), AUTOMATION_JUST_SAVED_MS);
    return () => clock.clearTimeout(timer);
  }, [justSaved]);

  // Bring the saved row into view once it renders (a new automation's row may
  // appear a beat after the save resolves). Scroll once per save, so the list
  // is not pulled back while the user scrolls during the highlight.
  useEffect(() => {
    if (!justSaved || scrolledSeq.current === justSaved.seq) return;
    const rowTestId = `automation-item-${justSaved.id}`;
    const row = rowByTestId(listRef.current, rowTestId);
    if (!(row instanceof HTMLElement)) return;
    scrolledSeq.current = justSaved.seq;
    row.scrollIntoView?.({ block: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
  }, [justSaved, filtered, reducedMotion]);

  // Roving-tabindex keyboard navigation over the filtered list, matching the
  // other management sidebars. Enter opens the editor, like a double-click:
  // nothing but Run types into a terminal (#6026). Ctrl/Cmd+Enter is Run.
  // On a folder, Enter opens or closes it (#7907).
  const toggleFolder = tree.toggle;
  const handleActivate = useCallback(
    (node: AutomationTreeNode) => (node.kind === "folder" ? toggleFolder(node.id) : edit(node.id)),
    [edit, toggleFolder]
  );
  const nav = useFlatRovingNav<AutomationTreeNode, HTMLElement>(nodes, nodeName, handleActivate, {
    onRename: (node) =>
      node.kind === "folder" ? folderRename.start(node.id) : startRename(node.id),
    onDelete: (node) =>
      node.kind === "folder" ? requestFolderDelete({ id: node.id }) : actions.onDelete(node.id),
    onMove: (node, delta) => tree.moveItem(node.id, delta),
  });
  // A moved folder keeps focus by its id: its rows move with it (#7907).
  const refocusFolderRef = useRef<string | null>(null);
  useEffect(() => {
    const id = refocusFolderRef.current;
    if (id === null) return;
    const index = nodes.findIndex((n) => n.id === id);
    if (index < 0) return;
    refocusFolderRef.current = null;
    nav.focusRow(index);
  }, [nodes, nav]);
  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    // A row's open menu is portaled out of the list, but its key events reach
    // here through the React tree: Enter on "Delete…" must not run the row.
    if (!e.currentTarget.contains(target)) return;
    // Enter and typing on a row's own button belong to the button.
    const onRow = target.getAttribute("role") === "treeitem";
    if (!onRow && (e.key === "Enter" || e.key.length === 1)) return;
    const index = Number(target.dataset?.rovingIndex);
    const node = onRow && Number.isInteger(index) ? nodes[index] : undefined;
    // The folder keys every foldered tree shares (#7907).
    if (node && handleFolderTreeKey(e, { nodes, index, toggleFolder, focusRow: nav.focusRow }))
      return;
    // A folder moves among its sibling folders, keeping focus by its id.
    const moveDelta = node?.kind === "folder" ? reorderShortcutDelta(e) : null;
    if (node && moveDelta !== null) {
      e.preventDefault();
      e.stopPropagation();
      refocusFolderRef.current = node.id;
      tree.folderMoves.moveBy(node.id, moveDelta);
      return;
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const automation = nodes[nav.activeIndex]?.item;
      if (!automation || e.repeat || running.has(automation.id)) return;
      if (runBlockedReason(automation, resolve, localSwitches) === null) handleRun(automation.id);
      return;
    }
    nav.onKeyDown(e);
  };

  const hasRows = automations.length > 0 || folders.length > 0;
  const reorderAutomations = useAppStore((s) => s.reorderAutomations);

  /** One row of the tree, with what shows below a folder (#7907). */
  const renderNode = (node: AutomationTreeNode, index: number) => {
    const rowProps = { ...nav.getItemProps(index), "aria-level": node.depth + 1 };
    if (node.kind === "folder" && node.folder) {
      const folder = node.folder;
      const empty = node.isExpanded && !node.hasChildren && !tree.filter;
      return (
        <div key={folder.id} role="none" className="automation-sidebar__folder">
          <AutomationFolderRow
            folder={folder}
            depth={node.depth}
            expanded={node.isExpanded}
            count={counts.get(folder.id) ?? 0}
            siblingNames={automationNames}
            filter={tree.filter}
            rowProps={rowProps}
            rename={folderRename}
            moves={tree.folderMoves}
            onToggle={toggleFolder}
            onNewSubfolder={setCreatingIn}
            onSortByName={sortFolderByName}
            onDelete={(id) => requestFolderDelete({ id })}
          />
          {creatingIn === folder.id && node.isExpanded && (
            <InlineFolderInput
              depth={node.depth + 1}
              validate={(name) => folderRename.validateNew(folder.id, name)}
              onConfirm={(name) => {
                setCreatingIn(undefined);
                void addFolder(name, folder.id);
              }}
              onCancel={() => setCreatingIn(undefined)}
            />
          )}
          {empty && creatingIn !== folder.id && (
            <EmptyFolderHint depth={node.depth + 1} folderId={folder.id} things="automations" />
          )}
        </div>
      );
    }
    const automation = node.item as Automation;
    return (
      <AutomationRow
        key={automation.id}
        automation={automation}
        depth={node.depth}
        targets={running.get(automation.id) ?? NO_TARGETS}
        runs={runSummaries.get(automation.id)}
        runTarget={runTarget}
        compact={compact}
        connectionName={connectionName}
        resolve={resolve}
        blocked={runBlockedReason(automation, resolve, localSwitches)}
        nextRun={nextScheduledRun(
          automation.id,
          schedules,
          schedulesPaused,
          blockedShort,
          triggerState(automation, { connectionName, resolve })?.on === false
        )}
        onSetTriggers={(id, on) => void handleSetTriggers(id, on)}
        actions={actions}
        justSaved={justSaved?.id === automation.id}
        rowProps={rowProps}
        rename={renaming.fieldFor(automation.id, automation.name)}
        siblingNames={automationNames}
      />
    );
  };

  return (
    <div ref={rootRef} className="automation-sidebar" data-testid="automation-sidebar">
      <SidebarToolbar
        align="center"
        aria-label="Automation actions"
        overflowLabel="More automation actions"
        overflowTestId="automation-toolbar-overflow"
        actions={[
          {
            id: "new",
            label: "New automation",
            shortLabel: "New",
            icon: <Plus size={ICON_SIZE.xs} />,
            primary: true,
            testId: "automation-new-btn",
            menu: [
              {
                id: "steps",
                label: "Step by step…",
                icon: <ListPlus size={ICON_SIZE.sm} />,
                onSelect: newFromSteps,
                testId: "automation-new-steps",
              },
              {
                id: "keys",
                label: "Typed keystrokes…",
                icon: <Keyboard size={ICON_SIZE.sm} />,
                onSelect: newFromKeys,
                testId: "automation-new-keys",
              },
              {
                id: "folder",
                label: "Folder",
                icon: <FolderPlus size={ICON_SIZE.sm} />,
                onSelect: () => {
                  setCreatingIn(null);
                  if (!useAutomationSections.getState().listOpen) setListOpen(true);
                },
                // The name field opens once the menu has closed, or its focus
                // return would blur and so cancel it (#5323).
                afterClose: true,
                testId: "automation-new-folder",
              },
              { type: "separator", id: "files-sep" },
              {
                id: "files",
                label: "Import or export…",
                icon: <ArrowDownUp size={ICON_SIZE.sm} />,
                onSelect: () =>
                  openSettingsTab({ category: "import", section: IMPORT_AUTOMATIONS_ANCHOR }),
                testId: "automation-files-btn",
              },
            ],
          },
          ...(recordingIntoEditor
            ? []
            : [
                {
                  id: "record",
                  label: recording ? "Stop recording" : "Record",
                  tooltip: recording
                    ? "Stop recording and name the automation"
                    : runTarget === null
                      ? "Open a terminal and record"
                      : `Record what you type in ${runTarget}`,
                  icon: recording ? (
                    <Square
                      size={ICON_SIZE.xs}
                      fill="currentColor"
                      className="automation-sidebar__stop-recording"
                    />
                  ) : (
                    <CircleDot size={ICON_SIZE.xs} />
                  ),
                  // Without a terminal it opens one.
                  onClick:
                    !recording && runTarget === null
                      ? () => void recordInNewTerminal()
                      : toggleRecording,
                  testId: "automation-record-btn",
                },
              ]),
        ]}
      >
        {/* Collapse / Expand all and Sort, as in Connections (#7907). */}
        <FolderTreeMenu
          testIdPrefix="automation-list"
          hasFolders={folders.length > 0}
          onCollapseAll={() => {
            setQuery("");
            tree.setAllExpanded(false);
          }}
          onExpandAll={() => {
            setQuery("");
            tree.setAllExpanded(true);
          }}
          onSortByName={() => sortFolderByName(null)}
        />
      </SidebarToolbar>
      <SidebarSearch
        things="automations"
        hasItems={hasRows}
        value={query}
        onValueChange={search}
        data-testid="automation-search"
      />
      {hasRows ? (
        // The list closes to leave its room to the History or Schedules (#6418);
        // its header still says how many there are.
        <SidebarSectionHeader
          title={t("automation.list.title")}
          count={automations.length}
          collapse={{
            expanded: listOpen,
            onToggle: () => setListOpen(!listOpen),
            controls: listId,
            testId: "automation-list-toggle",
          }}
          data-testid="automation-list-header"
        />
      ) : null}
      {hasRows && !listOpen ? null : !hasRows && creatingIn === undefined ? (
        <div className="automation-sidebar__list">
          <SidebarEmptyState
            icon={Zap}
            title={t("automation.empty.title")}
            purpose={t("automation.empty.description")}
            primaryAction={{
              label: recording
                ? "Stop recording"
                : runTarget === null
                  ? "Open a terminal and record"
                  : "Record",
              icon: <CircleDot size={ICON_SIZE.sm} />,
              onClick:
                !recording && runTarget === null
                  ? () => void recordInNewTerminal()
                  : toggleRecording,
              testId: "automation-empty-record-btn",
            }}
            secondaryAction={{
              label: "New step by step",
              icon: <ListPlus size={ICON_SIZE.sm} />,
              onClick: newFromSteps,
              testId: "automation-empty-new-btn",
            }}
            data-testid="automation-empty"
          />
        </div>
      ) : nodes.length === 0 && creatingIn === undefined ? (
        <div id={listId} className="automation-sidebar__list">
          <SidebarNoResults
            things="automations"
            query={query}
            onClear={() => setQuery("")}
            clearTestId="automation-clear-search-btn"
            data-testid="automation-no-results"
          />
        </div>
      ) : (
        // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys
        <div
          ref={listRef}
          id={listId}
          className="automation-sidebar__list"
          data-testid="automation-list"
          role="tree"
          aria-label="Automations"
          onKeyDown={handleListKeyDown}
        >
          <ReorderList
            type={AUTOMATION_REORDER_TYPE}
            items={allAutomations}
            onReorder={(move) => void reorderAutomations(move.oldIndex, move.newIndex)}
            onDrop={tree.onDrop}
            previewTypes={[AUTOMATION_FOLDER_DRAG_TYPE]}
            nameOf={(id) =>
              allAutomations.find((a) => a.id === id)?.name ??
              folders.find((f) => `folder-drag:${f.id}` === id)?.name ??
              id
            }
          >
            <AutomationTreeRoot enabled={folders.length > 0}>
              {creatingIn === null && (
                <InlineFolderInput
                  depth={0}
                  validate={(name) => folderRename.validateNew(null, name)}
                  onConfirm={(name) => {
                    setCreatingIn(undefined);
                    void addFolder(name, null);
                  }}
                  onCancel={() => setCreatingIn(undefined)}
                />
              )}
              {nodes.map((node, index) => renderNode(node, index))}
            </AutomationTreeRoot>
          </ReorderList>
        </div>
      )}
      <SchedulesSection collapse={{ expanded: schedulesOpen, onChange: setSchedulesOpen }} />
      <HistorySection
        automationId={historyAutomationId}
        onFilterChange={setHistoryAutomationId}
        collapse={{ expanded: historyOpen, onChange: setHistoryOpen }}
      />
      <WorkflowRunOutput />
      <RunTargetsDialog
        open={runOnId !== null}
        automations={runOnItems}
        emptyText="This automation no longer exists."
        onOpenChange={(open) => {
          if (!open) setRunOnId(null);
        }}
        onRun={(id, targetTabIds, { parallel }) =>
          void runAutomation(id, { targetTabIds, parallel })
        }
      />
      {deletion.dialog}
      {folderDelete.dialog}
    </div>
  );
}
