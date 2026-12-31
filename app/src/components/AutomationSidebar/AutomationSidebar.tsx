import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type React from "react";
import { CircleDot, FolderPlus, Plus } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { getActiveTab, useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import {
  SidebarEmptyState,
  SidebarPrimaryElsewhere,
  SidebarSearch,
  toast,
  StopIcon,
} from "@/components/ui";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import { RunTargetsDialog } from "@/components/Automations/RunTargetsDialog";
import { usedBy } from "@/utils/automationUses";
import { useScheduleLabels } from "@/components/Schedules/useScheduleLabels";
import { SchedulesSection } from "@/components/Schedules";
import { WorkflowRunOutput } from "@/components/WorkflowSidebar/WorkflowRunOutput";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { captureDeleteFocus } from "@/utils/deleteFocus";
import { hiddenAutomations } from "@/store/hiddenWhileDeleting";
import { itemId, useWithoutHidden } from "@/utils/undoableDelete";
import { useLocalProcessSwitches } from "@/hooks/useExperimentalFeatures";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useListSelection } from "@/hooks/useListSelection";
import { SelectionCountLine } from "@/components/Sidebar/SelectionCountLine";
import { bulkNamesList } from "@/components/Sidebar/connectionSelection";
import { deleteTitleMany } from "@/utils/deleteWording";
import { quoteName } from "@/utils/joinWords";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useSiblingNames } from "@/hooks/useSiblingNames";

import { scrollIntoViewRespectingMotion } from "@/utils/reduceMotion";
import { useJustSavedRow } from "@/hooks/useJustSavedRow";
import { t, tf } from "@/i18n/catalog";
import type { Automation } from "@/types/generated/Automation";
import { runBlockedReason, runBlockedSetting } from "@/utils/runBlocked";
import { AutomationRow } from "./AutomationRow";
import { reorderShortcutDelta } from "@/hooks/useListReorder";
import { ReorderList } from "@/components/ui/ReorderList";
import { handleFolderTreeKey } from "@/hooks/folderTreeKeys";
import { useFolderRename } from "@/hooks/useFolderRename";
import { folderTreeMenuEntries } from "@/components/Sidebar/FolderTreeMenu";
import { withImportExportEntry } from "@/components/Sidebar/ImportExportMenuEntry";
import { InlineFolderInput } from "@/components/Sidebar/InlineFolderInput";
import { itemCountsByFolder } from "@/utils/folderTree";
import { AutomationFolderNode } from "./AutomationFolderNode";
import { useAutomationFolderDelete } from "./useAutomationFolderDelete";
import { FolderTreeRoot } from "@/components/Sidebar/FolderTreeRoot";
import {
  AUTOMATION_FOLDER_DRAG_TYPE,
  AUTOMATION_REORDER_TYPE,
  AUTOMATION_ROOT_DROP_ID,
  AUTOMATION_ROOT_DROP_TYPE,
  automationSearchFields,
  useAutomationTree,
  type AutomationTreeNode,
} from "./useAutomationTree";
import type { AutomationRowActions } from "./AutomationRowMenu";
import { HistorySection } from "./HistorySection";
import { matchCountLabel, searchHit } from "@/utils/searchHighlight";
import { nextScheduledRun, summarizeRuns, triggerState } from "./automationRowInfo";
import {
  automationSectionOpen,
  useAutomationSectionOpen,
  useAutomationSections,
} from "./automationSections";
import { useAutomationEditors } from "./useAutomationEditors";
import { useRunningAutomations } from "./useRunningAutomations";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { IMPORT_AUTOMATIONS_ANCHOR } from "@/components/Settings/settingsAnchors";
import "./AutomationSidebar.css";

const NO_TARGETS: never[] = [];

/** The row with this test id anywhere in the list (rows sit inside folders, #7907). */
function rowByTestId(list: HTMLElement | null, testId: string): Element | undefined {
  return Array.from(list?.querySelectorAll("[data-testid]") ?? []).find(
    (el) => el.getAttribute("data-testid") === testId
  );
}

/** A tree row's name, for type-ahead. */
const nodeName = (node: AutomationTreeNode) => node.folder?.name ?? node.item?.name ?? "";

/** The id a row joins the multi-selection by (#9685); a folder joins none. */
const selectableId = (node: AutomationTreeNode) => (node.kind === "folder" ? null : node.id);

/**
 * The Automations sidebar (#5818, slice 6): the one place to find, run and
 * create an automation. It replaces the Macros and Workflows sidebars.
 *
 * Toolbar: New (automation, folder) and Record, both named
 * in text and in view at every width; "Import or export…", a link to the
 * settings, ends its "…" (#8178). The list holds every automation, searchable by name, description and tag; rows show names and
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
  const historyOpen = useAutomationSectionOpen("history");
  const setHistoryOpen = useAutomationSections((s) => s.setHistoryOpen);
  const listOpen = useAutomationSectionOpen("list");
  const setListOpen = useAutomationSections((s) => s.setListOpen);
  const listId = useId();
  const schedulesOpen = useAutomationSectionOpen("schedules");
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
      if (value.trim() !== "" && !automationSectionOpen("list")) setListOpen(true);
    },
    [setQuery, setListOpen]
  );

  // The row just saved (from the editor or a recording), marked briefly so the
  // user sees which one changed (#5687). What was saved before is not marked.
  // The mark is the shared one (#7954), unmarked by useJustSavedRow.
  const justSaved = useJustSavedRow(useAutomationSections((s) => s.saved));
  const scrolledSeq = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);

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

  // The multi-selection (#9685), the one Connections has: Shift/Ctrl/Cmd+click,
  // Shift+Arrow, Ctrl/Cmd+A, and the menu's bulk Move to folder and Delete.
  const listSelection = useListSelection(nodes, selectableId);
  const { targetsFor, bulkCountOf } = listSelection;
  const clearSelection = listSelection.selection.clearSelection;

  const deletion = useUndoableDelete<{ ids: string[] }>({
    entity: "automation",
    describe: ({ ids }) => {
      const nameOf = (id: string) => automations.find((a) => a.id === id)?.name ?? id;
      if (ids.length === 1) {
        const uses = usedBy(ids[0], automations, schedules);
        return { name: nameOf(ids[0]), details: [uses], alwaysAsk: uses !== "" };
      }
      // A bulk delete names what goes and always asks, as Connections' does.
      const uses = ids.map((id) =>
        usedBy(id, automations, schedules).replace(/^It /, `${quoteName(nameOf(id))} `)
      );
      return {
        name: "",
        title: deleteTitleMany("automation", ids.length),
        details: [`${bulkNamesList(ids.map(nameOf))}.`, ...uses],
        alwaysAsk: true,
      };
    },
    removal: {
      hidden: hiddenAutomations,
      id: ({ ids }) => ids,
      commit: async ({ ids }) => {
        for (const id of ids) await deleteAutomationFromBackend(id);
      },
      toastTestId: "automation-delete-undo-toast",
    },
    onDeleted: ({ ids }) => {
      if (ids.length > 1) clearSelection();
    },
  });
  const requestDelete = deletion.request;

  // Folders (#7907): created, renamed and deleted as connection folders are.
  const addFolder = useAppStore((s) => s.addAutomationFolder);
  const updateFolder = useAppStore((s) => s.updateAutomationFolder);
  const sortFolderByName = useAppStore((s) => s.sortAutomationFolderByName);
  const moveAutomationsToFolder = useAppStore((s) => s.moveAutomationsToFolder);
  /** Where the new-folder input shows: `null` = the top level; `undefined` = nowhere. */
  const [creatingIn, setCreatingIn] = useState<string | null | undefined>(undefined);
  const folderDelete = useAutomationFolderDelete(folders, tree.automations);
  const requestDeleteOfFolder = folderDelete.request;
  // Focus goes on to the next row, and back to the folder after Undo (#9734).
  const requestFolderDelete = useCallback(
    ({ id }: { id: string }) =>
      requestDeleteOfFolder(
        { id },
        captureDeleteFocus(() => listRef.current, [`folder-toggle-${id}`])
      ),
    [requestDeleteOfFolder]
  );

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

  const { edit, newAutomation, newAutomationIn, newFromAutomation } = useAutomationEditors();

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
      onDelete: (id) => {
        const ids = targetsFor(id).filter((v) => automations.some((a) => a.id === v));
        // Focus goes on to the next row, and back after Undo (#9723).
        const focus = captureDeleteFocus(
          () => listRef.current,
          ids.map((v) => `automation-item-${v}`)
        );
        if (ids.length > 0) requestDelete({ ids }, focus);
      },
      onMove: tree.moveItem,
      canMove: tree.canMoveItem,
      folderTargets: tree.folderTargets,
      // A row of a multi-selection moves the whole selection, as in Connections.
      onMoveToFolder: (id, folderId) => {
        const ids = targetsFor(id);
        moveAutomationsToFolder(ids, folderId);
        if (ids.length > 1) clearSelection();
      },
    }),
    [
      targetsFor,
      clearSelection,
      automations,
      tree,
      moveAutomationsToFolder,
      duplicateAutomation,
      edit,
      handleRun,
      handleStop,
      newFromAutomation,
      openScheduleEditor,
      requestDelete,
      startRename,
      showHistoryOf,
    ]
  );

  // Bring the saved row into view once it renders (a new automation's row may
  // appear a beat after the save resolves). Scroll once per save, so the list
  // is not pulled back while the user scrolls during the highlight.
  useEffect(() => {
    if (!justSaved || scrolledSeq.current === justSaved.seq) return;
    const rowTestId = `automation-item-${justSaved.id}`;
    const row = rowByTestId(listRef.current, rowTestId);
    if (!(row instanceof HTMLElement)) return;
    scrolledSeq.current = justSaved.seq;
    scrollIntoViewRespectingMotion(row, { block: "nearest" });
  }, [justSaved, filtered]);

  // Roving-tabindex keyboard navigation over the filtered list, matching the
  // other management sidebars. Enter opens the editor, like a double-click:
  // nothing but Run types into a terminal (#6026). Space is the row's run
  // control, as on a connection or a service (#9554): Run, or Stop while it
  // runs. Ctrl/Cmd+Enter stays a Run alias. On a folder, Enter opens or
  // closes it (#7907).
  const toggleFolder = tree.toggle;
  const handleActivate = useCallback(
    (node: AutomationTreeNode) => (node.kind === "folder" ? toggleFolder(node.id) : edit(node.id)),
    [edit, toggleFolder]
  );
  /** Run `automation`, unless it runs already or cannot run (its menu says why). */
  const runIfAble = (automation: Automation) => {
    if (running.has(automation.id)) return;
    if (runBlockedReason(automation, resolve, localSwitches) === null) handleRun(automation.id);
  };
  const nav = useFlatRovingNav<AutomationTreeNode, HTMLElement>(nodes, nodeName, handleActivate, {
    onRename: (node) =>
      node.kind === "folder" ? folderRename.start(node.id) : startRename(node.id),
    onDelete: (node) =>
      node.kind === "folder" ? requestFolderDelete({ id: node.id }) : actions.onDelete(node.id),
    onMove: (node, delta) => tree.moveItem(node.id, delta),
    select: listSelection.select,
    onRun: (node) => {
      const automation = node.item;
      if (!automation) return;
      if (running.has(automation.id)) handleStop(automation.id);
      else runIfAble(automation);
    },
    canRun: (node) => node.kind !== "folder",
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
      if (automation && !e.repeat) runIfAble(automation);
      return;
    }
    nav.onKeyDown(e);
  };

  const hasRows = automations.length > 0 || folders.length > 0;
  // The search hid every automation (#8175): the search shows the one
  // no-results block and "All automations", filtered to zero, hides.
  const nothingMatches = hasRows && nodes.length === 0 && creatingIn === undefined;
  // Nothing saved yet: the first-use card stands in for the list.
  const showsFirstUseCard = !hasRows && creatingIn === undefined;
  const reorderAutomations = useAppStore((s) => s.reorderAutomations);

  /** One row of the tree, with what shows below a folder (#7907). */
  const renderNode = (node: AutomationTreeNode, index: number) => {
    const level = node.depth + 1;
    if (node.kind === "folder" && node.folder) {
      return (
        <AutomationFolderNode
          key={node.id}
          node={node}
          count={counts.get(node.id) ?? 0}
          siblingNames={automationNames}
          filter={tree.filter}
          rowProps={{ ...nav.getItemProps(index), "aria-level": level }}
          rename={folderRename}
          moves={tree.folderMoves}
          creatingIn={creatingIn}
          setCreatingIn={setCreatingIn}
          onCreate={(name, parentId) => void addFolder(name, parentId)}
          onToggle={toggleFolder}
          onSortByName={sortFolderByName}
          onDelete={(id) => requestFolderDelete({ id })}
          onNewAutomation={newAutomationIn}
        />
      );
    }
    const automation = node.item as Automation;
    const blockingSetting = runBlockedSetting(automation, resolve, localSwitches);
    return (
      <AutomationRow
        key={automation.id}
        automation={automation}
        depth={node.depth}
        targets={running.get(automation.id) ?? NO_TARGETS}
        runs={runSummaries.get(automation.id)}
        runTarget={runTarget}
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
        blockingSetting={blockingSetting}
        onOpenBlockingSetting={() => {
          if (blockingSetting) openSettingsTab({ category: blockingSetting });
        }}
        actions={actions}
        bulkCount={bulkCountOf(automation.id)}
        justSaved={justSaved?.id === automation.id}
        rowProps={{ ...nav.getRowProps(index), "aria-level": level }}
        rename={renaming.fieldFor(automation.id, automation.name)}
        siblingNames={automationNames}
        searchHit={searchHit(automationSearchFields(automation), query)}
      />
    );
  };

  return (
    <div className="automation-sidebar" data-testid="automation-sidebar">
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
            icon: <Plus size={ICON_SIZE.sm} />,
            primary: true,
            testId: "automation-new-btn",
            menu: [
              // One entry, no kind to choose (#8297): the editor offers the
              // first step, "Type keys" among them, and recording.
              {
                id: "automation",
                label: "Automation…",
                icon: <Plus size={ICON_SIZE.sm} />,
                onSelect: newAutomation,
                testId: "automation-new-automation",
              },
              {
                id: "folder",
                label: "Folder",
                icon: <FolderPlus size={ICON_SIZE.sm} />,
                onSelect: () => {
                  setCreatingIn(null);
                  if (!automationSectionOpen("list")) setListOpen(true);
                },
                // The name field opens once the menu has closed, or its focus
                // return would blur and so cancel it (#5323).
                afterClose: true,
                testId: "automation-new-folder",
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
                    <StopIcon size={ICON_SIZE.sm} className="automation-sidebar__stop-recording" />
                  ) : (
                    <CircleDot size={ICON_SIZE.sm} />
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
        // Collapse / Expand all and Sort, as in Connections (#7907), share the
        // toolbar's one "…" with any folded action (#8144).
        // "Import or export…" ends it, the same in every list view (#8178).
        menuEntries={withImportExportEntry(
          folderTreeMenuEntries({
            testIdPrefix: "automation-list",
            hasFolders: folders.length > 0,
            onCollapseAll: () => {
              setQuery("");
              tree.setAllExpanded(false);
            },
            onExpandAll: () => {
              setQuery("");
              tree.setAllExpanded(true);
            },
            onSortByName: () => sortFolderByName(null),
          }),
          { section: IMPORT_AUTOMATIONS_ANCHOR, testId: "automation-files-btn" }
        )}
      />
      <SidebarSearch
        things="automations"
        hasItems={hasRows}
        value={query}
        onValueChange={search}
        matchCount={tree.filter ? matchCountLabel(tree.filter.matchCount) : null}
        countTestId="automation-search-count"
        nothingMatches={nothingMatches}
        noResultsTestId="automation-no-results"
        noResultsClearTestId="automation-clear-search-btn"
        data-testid="automation-search"
        // Enter opens the top hit, the same as Enter on its row (#8576).
        onActivateTopHit={() => nodes[0] && handleActivate(nodes[0])}
      />
      {hasRows && !nothingMatches ? (
        // The list closes to leave its room to the History or Schedules (#6418);
        // closed, its header says how many there are. Open, it is a plain
        // header, as Connections' "Saved" (#8097).
        <SidebarSectionHeader
          title={t("automation.list.title")}
          count={listOpen ? undefined : automations.length}
          collapse={{
            expanded: listOpen,
            onToggle: () => setListOpen(!listOpen),
            controls: listId,
            testId: "automation-list-toggle",
          }}
          data-testid="automation-list-header"
        />
      ) : null}
      {(hasRows && !listOpen) || nothingMatches ? null : showsFirstUseCard ? (
        <div className="automation-sidebar__list">
          <SidebarEmptyState
            icon={MEANING_ICONS.automation}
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
              label: "New automation",
              icon: <Plus size={ICON_SIZE.sm} />,
              onClick: newAutomation,
              testId: "automation-empty-new-btn",
            }}
            data-testid="automation-empty"
          />
        </div>
      ) : (
        <>
          {/* "3 selected · Clear" while automations are multi-selected (#9685). Always
              mounted, so a screen reader hears the count and the clear (#9722). */}
          <SelectionCountLine
            count={listSelection.count}
            onClear={clearSelection}
            noun="automations"
            testIdPrefix="automation-selection"
          />
          {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys; a click on empty space clears the selection, as Escape on a row does (#9723) */}
          <div
            ref={listRef}
            id={listId}
            className="automation-sidebar__list"
            data-testid="automation-list"
            role="tree"
            aria-label="Automations"
            aria-multiselectable="true"
            onKeyDown={handleListKeyDown}
            onClick={listSelection.selection.handleAreaClick}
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
              <FolderTreeRoot
                dropId={AUTOMATION_ROOT_DROP_ID}
                dropType={AUTOMATION_ROOT_DROP_TYPE}
                enabled={folders.length > 0}
                className="automation-sidebar__tree"
                testId="automation-tree-root"
              >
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
              </FolderTreeRoot>
            </ReorderList>
          </div>
        </>
      )}
      {/* The area's first-use card above holds the one primary button while it
          shows, so the Schedules group's first step is secondary (#9989). */}
      <SidebarPrimaryElsewhere when={showsFirstUseCard}>
        <SchedulesSection collapse={{ expanded: schedulesOpen, onChange: setSchedulesOpen }} />
      </SidebarPrimaryElsewhere>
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
