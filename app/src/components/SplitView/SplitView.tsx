import {
  useState,
  useCallback,
  useEffect,
  useRef,
  useMemo,
  lazy,
  Suspense,
  forwardRef,
  type ComponentProps,
  type SyntheticEvent,
} from "react";
import { connectOverlayIdentity } from "@/utils/connectStages";
import { getJumpHosts } from "@/utils/jumpHost";
import { containerImageOf } from "@/utils/containerImage";
import { Group, Panel, Separator, useGroupRef } from "react-resizable-panels";
import {
  EVEN_OUT_PANELS_EVENT,
  PANEL_MIN_SIZE,
  RESIZE_PANEL_EVENT,
  evenLayout,
  evenNeighbours,
  resizeLayout,
  resizeStepPercent,
  type EvenOutPanelsDetail,
  type PanelLayout,
  type ResizePanelDetail,
} from "./evenPanels";
import { announce } from "@/services/announcer";
import { createPortal } from "react-dom";
import {
  DndContext,
  DragEndEvent,
  DragMoveEvent,
  DragStartEvent,
  DragOverlay,
} from "@dnd-kit/core";
import { DND_KEYBOARD_ROUTE, useDndSetup } from "@/components/ui/dndSetup";
import { FileInput } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  useProjectedSessionLifecycle,
  useProjectedSessionLifecycleMaps,
  useSessionAutoReconnect,
} from "@/store/useSessionLifecycle";
import {
  groupRenderTree,
  useActivePanelId,
  useActiveTabGroupId,
  useLayoutRenderTree,
  useLayoutTabGroups,
} from "@/store/layoutSelectors";
import { PanelNode, LeafPanel, TerminalTab } from "@/types/terminal";
import {
  PanePositionsProvider,
  paneLabel,
  separatorLabel,
  sessionTabId,
  sessionTabPanelId,
  usePanePosition,
  usePanePositions,
} from "./paneA11y";
import { getAllLeaves, findLeafByTab, isWindowEmpty, normalizeSizes } from "@/utils/panelTree";
import { usePanelSizeReport } from "./usePanelSizeReport";
import { usePanelSplitRefusal } from "./usePanelSplitRefusal";
import { broadcastPanelClass } from "@/utils/broadcastPanel";
import { useBroadcastRoles } from "@/store/useBroadcastRoles";
import { BroadcastTargetNotice } from "@/components/Terminal/BroadcastTargetNotice";
import { getTabDisplayTitle } from "@/utils/editorTabTitle";
import { usePaneFileDrop } from "@/hooks/usePaneFileDrop";
import { TabKindGlyph } from "@/components/Terminal/TabKindGlyph";
import { useTerminalRegistry } from "@/components/Terminal/TerminalRegistry";
import { TabBar } from "@/components/Terminal/TabBar";
import { canMoveTabToWindow } from "@/components/Terminal/tabMenuCapabilities";
import { ColorPickerDialog } from "@/components/Terminal/ColorPickerDialog";
import { RenameDialog } from "@/components/Terminal/RenameDialog";
import { useTabInlineRename } from "@/components/Terminal/useTabInlineRename";
import { TerminalSearchBar } from "@/components/Terminal/TerminalSearchBar";
import { LatestOutputPill } from "@/components/Terminal/LatestOutputPill";
import { TerminalCornerStack } from "@/components/Terminal/TerminalCornerStack";
import { TerminalBellChip } from "@/components/Terminal/TerminalBellChip";
import { TerminalTextSizeIndicator } from "@/components/Terminal/TerminalTextSizeIndicator";
import { TerminalLeaveHint } from "@/components/Terminal/TerminalLeaveHint";
import { TerminalMouseModeHint } from "@/components/Terminal/TerminalMouseModeHint";
import { TerminalConnectionOverlay } from "@/components/Terminal/TerminalConnectionOverlay";
import {
  sessionEndNoticeForTab,
  TerminalDisconnectOverlay,
} from "@/components/Terminal/TerminalDisconnectOverlay";
import { consumeTerminalRefocusPending } from "@/components/Terminal/terminalRefocus";
import { AgentSetupTabStrip, agentSetupTabNotice } from "@/components/Terminal/AgentSetupTabStrip";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { isFocusInOpenMenu, isFocusUnclaimed } from "@/utils/focusGuard";
import { TerminalFilesOnlyPanel } from "@/components/Terminal/TerminalFilesOnlyPanel";
import {
  TerminalEvictedOverlay,
  TerminalWindowEvictedOverlay,
} from "@/components/Terminal/TerminalEvictedOverlay";
import { useWindowEviction } from "@/hooks/useWindowEviction";
import { terminalConnectPhase } from "@/utils/tabStatus";
import { TerminalViewModeBanner } from "@/components/Terminal/TerminalViewModeBanner";
import { ImportedCommandBanner } from "@/components/Terminal/ImportedCommandBanner";
import { InitialCommandHeldNotice } from "@/components/Terminal/InitialCommandHeldNotice";
import { DirectoryFallbackStrip } from "@/components/Terminal/DirectoryFallbackStrip";
import { SerialAdvisoryStrip } from "@/components/Terminal/SerialAdvisoryStrip";
import { AutoLoginFailureStrip } from "@/components/Terminal/AutoLoginFailureStrip";
import { AgentForwardingStrip } from "@/components/Terminal/AgentForwardingStrip";
import { ImportedConnectionPrompt } from "@/components/Terminal/ImportedConnectionPrompt";
import { ConnectOnShowGate } from "./ConnectOnShowGate";
import { RemoteEditorGate } from "./RemoteEditorGate";
import { Spinner, Tooltip } from "@/components/ui";
import { PanelDropZone } from "./PanelDropZone";
import { keepDragChipInWindow } from "./tabDragPreview";
import { EmptyWindowState } from "./EmptyWindowState";
import { PanelErrorBoundary } from "./PanelErrorBoundary";
import { ZoomOverlay } from "./ZoomOverlay";
import { NetworkToolHost } from "./NetworkToolHost";
import { NetworkToolSlot } from "./NetworkToolSlot";
import { TerminalContextMenu, useTerminalQuickActionMode } from "./TerminalContextMenu";
import { TerminalTabMenuSection } from "./TerminalTabMenuSection";
import { requestTabClose } from "@/utils/tabCloseFlow";
import {
  isSerialTerminalTab,
  probeAgentSerialLine,
  useSerialLineStore,
} from "@/services/serialLine";
import {
  describePointerHits,
  dispatchTabDrop,
  isOutsideViewport,
  resolveTabDrop,
  type Point,
  type PointerHit,
} from "./resolveTabDrop";
import { createDwellTimer, GROUP_DWELL_MS } from "./dwellTimer";
import { tearOffTab } from "./tearOffTab";
import { liveTearOffOps } from "./liveTearOffOps";
import "./SplitView.css";

/**
 * Normalize a dnd-kit id to a string. dnd-kit types ids as `string | number`;
 * termiHub tab/panel ids are strings, so normalize defensively rather than
 * asserting with an unchecked cast.
 */
export function dndId(id: string | number): string {
  return String(id);
}

/**
 * Safely read a string `panelId` from dnd-kit `data.current`, which is typed
 * `unknown` (any draggable/droppable can attach arbitrary data). Returns
 * `undefined` for any shape that does not carry a string `panelId`.
 */
export function readDndPanelId(data: unknown): string | undefined {
  if (data && typeof data === "object") {
    const panelId = (data as { panelId?: unknown }).panelId;
    if (typeof panelId === "string") return panelId;
  }
  return undefined;
}

/**
 * Narrow a dnd-kit `activatorEvent` to a `PointerEvent`, or `null` for any other
 * input source (a keyboard/touch sensor). Callers only read pointer coordinates
 * when this returns a real `PointerEvent`, instead of asserting the type.
 */
export function asPointerEvent(event: unknown): PointerEvent | null {
  return typeof PointerEvent !== "undefined" && event instanceof PointerEvent ? event : null;
}

/**
 * Safely read a string `sessionType` from a remote-session connection config,
 * which is an untyped bag on the tab config. Returns `""` when absent or the
 * wrong shape, instead of an unchecked cast.
 */
export function readSessionType(config: unknown): string {
  if (config && typeof config === "object") {
    const sessionType = (config as { sessionType?: unknown }).sessionType;
    if (typeof sessionType === "string") return sessionType;
  }
  return "";
}

export { copyTerminalSelection } from "./TerminalContextMenu";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { DRAG_OVERLAY_CLASS } from "@/components/ui/dragOverlay";
/**
 * The file editor is code-split out of the main bundle. It statically
 * pulls in Monaco (`monaco-editor` + `@monaco-editor/react`) and, transitively,
 * Shiki — several MB of editor machinery. SplitView is always mounted, so a static
 * import would drag all of that into the eager entry chunk even for the common
 * terminal-only session that never opens a file. Loading it lazily means the Monaco
 * chunk is fetched only the first time an editor tab is actually rendered; the
 * `<Suspense>` fallback below covers that one-time fetch. All editor behaviour
 * (zoom dormancy, shared-model lifecycle, dirty/save guards, the large-file guard)
 * lives inside FileEditor and is unchanged by loading it this way.
 */
const FileEditor = lazy(() =>
  import("@/components/FileEditor").then((m) => ({ default: m.FileEditor }))
);

/**
 * The remaining non-terminal tab surfaces are code-split out of the eager entry
 * chunk the same way. Each renders only when a tab of its content type
 * exists, and none is needed on first paint — the common session opens straight to a
 * terminal — yet a static import would pull every one (Settings and its whole
 * registry, the schema-driven ConnectionEditor + DynamicForm, the network-diagnostic
 * tooling, the remote-desktop canvas, the log viewer, the tunnel/workspace/plugin
 * editors, the SFTP file browser) into the monolithic startup bundle. Loading each
 * lazily fetches its chunk only the first time that surface is opened; every render
 * site is wrapped in `<Suspense fallback={<LazyPanelFallback />}>` so the one-time
 * fetch shows the same lightweight spinner as the editor. Behaviour is unchanged —
 * the surfaces mount, stay mounted across tab switches, and render exactly as before.
 * The terminal path (TabBar, TerminalSlot, search bar, connection/disconnect overlays)
 * stays statically imported so a terminal-only session never waits on a chunk fetch.
 */
const SettingsPanel = lazy(() =>
  import("@/components/Settings/SettingsPanel").then((m) => ({ default: m.SettingsPanel }))
);
const ConnectionEditor = lazy(() =>
  import("@/components/ConnectionEditor/ConnectionEditor").then((m) => ({
    default: m.ConnectionEditor,
  }))
);
const LogViewer = lazy(() =>
  import("@/components/LogViewer/LogViewer").then((m) => ({ default: m.LogViewer }))
);
const FileServerEditor = lazy(() =>
  import("@/components/ServiceEditor/FileServerEditor").then((m) => ({
    default: m.FileServerEditor,
  }))
);
const TunnelEditor = lazy(() =>
  import("@/components/TunnelEditor/TunnelEditor").then((m) => ({ default: m.TunnelEditor }))
);
const WorkspaceEditor = lazy(() =>
  import("@/components/WorkspaceEditor/WorkspaceEditor").then((m) => ({
    default: m.WorkspaceEditor,
  }))
);
const TransferView = lazy(() =>
  import("@/components/TransferView").then((m) => ({ default: m.TransferView }))
);
const PluginDetailPanel = lazy(() =>
  import("@/components/Plugins/PluginDetailPanel").then((m) => ({ default: m.PluginDetailPanel }))
);
const RemoteDesktopTab = lazy(() =>
  import("@/components/RemoteDesktop/RemoteDesktopTab").then((m) => ({
    default: m.RemoteDesktopTab,
  }))
);
const FileBrowserTab = lazy(() =>
  import("@/components/Terminal/FileBrowserTab").then((m) => ({ default: m.FileBrowserTab }))
);
const AgentErrorTab = lazy(() =>
  import("@/components/Terminal/AgentErrorTab").then((m) => ({ default: m.AgentErrorTab }))
);

/**
 * Lightweight loading state shown while a lazily-loaded panel chunk (the file
 * editor) is being fetched. Deliberately free of any Monaco/Shiki import so it can
 * render before the editor chunk arrives; its styling lives in the eager
 * SplitView.css.
 */
function LazyPanelFallback() {
  return (
    <div className="split-view__lazy-fallback">
      <Spinner size="md" label={null} />
    </div>
  );
}

// One options object, so dnd-kit keeps its sensor across renders (#6623).
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } };

export function SplitView() {
  // The active group's tree, composed on demand from the `layout` region view
  // plus the by-id tab content (#2151, #2562).
  const rootPanel = useLayoutRenderTree();
  const tabGroups = useLayoutTabGroups();
  const activeTabGroupId = useActiveTabGroupId();
  const setActivePanel = useAppStore((s) => s.setActivePanel);
  const addTabGroupWithTab = useAppStore((s) => s.addTabGroupWithTab);
  const reorderTabs = useAppStore((s) => s.reorderTabs);
  const moveTab = useAppStore((s) => s.moveTab);
  const splitPanelWithTab = useAppStore((s) => s.splitPanelWithTab);
  const moveTabToGroup = useAppStore((s) => s.moveTabToGroup);
  const moveTabToGroupPanel = useAppStore((s) => s.moveTabToGroupPanel);
  const setActiveTabGroup = useAppStore((s) => s.setActiveTabGroup);
  const setDraggingTabId = useAppStore((s) => s.setDraggingTabId);
  const zoomedTabId = useAppStore((s) => s.zoomedTabId);
  // An agent-hosted serial tab's rows appear once its levels are known (#6761).
  const serialLineStates = useSerialLineStore((s) => s.states);
  const setZoomedTabId = useAppStore((s) => s.setZoomedTabId);
  const terminalSpawnErrors = useAppStore((s) => s.terminalSpawnErrors);
  // Connecting flags sourced from the authoritative `session-lifecycle` region
  // (#2205).
  const { terminalConnecting } = useProjectedSessionLifecycleMaps();
  const terminalAutoRetryCountZoom = useAppStore((s) => s.terminalAutoRetryCount);
  const terminalWaitingForAgentZoom = useAppStore((s) => s.terminalWaitingForAgent);
  const terminalReattachingZoom = useAppStore((s) => s.terminalReattaching);
  const tabHorizontalScrollingZoom = useAppStore((s) => s.tabHorizontalScrolling);
  const setTabHorizontalScrollingZoom = useAppStore((s) => s.setTabHorizontalScrolling);
  const tabColorsZoom = useAppStore((s) => s.tabColors);
  const setTabColorZoom = useAppStore((s) => s.setTabColor);
  const renameTabZoom = useAppStore((s) => s.renameTabByUser);

  const [zoomColorPickerOpen, setZoomColorPickerOpen] = useState(false);
  const [zoomRenameOpen, setZoomRenameOpen] = useState(false);
  const zoomQuickAction = useTerminalQuickActionMode();

  // Find the zoomed tab's metadata for the overlay header
  const zoomedTab = useMemo(() => {
    if (!zoomedTabId) return null;
    for (const leaf of getAllLeaves(rootPanel)) {
      const tab = leaf.tabs.find((t) => t.id === zoomedTabId);
      if (tab) return tab;
    }
    return null;
  }, [zoomedTabId, rootPanel]);

  // Disambiguated title for the zoomed editor tab (#1640), matching the tab strip.
  const zoomedTabTitle = useMemo(() => {
    if (!zoomedTab) return "";
    const allTabs = getAllLeaves(rootPanel).flatMap((leaf) => leaf.tabs);
    return getTabDisplayTitle(zoomedTab, allTabs);
  }, [zoomedTab, rootPanel]);

  // Empty-window first-class state (#1902): the window holds zero tabs across
  // every tab group — right after "New Window", or after its last tab was moved
  // or closed. When empty we render the CTA in place of the tab-bar/panel tree
  // (see below).
  const windowEmpty = useMemo(
    () => isWindowEmpty(rootPanel, tabGroups, activeTabGroupId),
    [rootPanel, tabGroups, activeTabGroupId]
  );

  const dismissZoom = useCallback(() => setZoomedTabId(null), [setZoomedTabId]);

  const [activeDragTab, setActiveDragTab] = useState<TerminalTab | null>(null);
  // The group a drag started in (#6201). A dwell on another group's chip shows
  // that group mid-drag, but the drag stays with its own DndContext: that
  // context keeps its handlers and its overlay until the drop.
  const [dragGroupId, setDragGroupId] = useState<string | null>(null);
  // Holding a dragged tab over another group's chip for 500 ms shows that group
  // The timer lives as long as the view.
  const switchGroupRef = useRef(setActiveTabGroup);
  switchGroupRef.current = setActiveTabGroup;
  const [dwell] = useState(() =>
    createDwellTimer(GROUP_DWELL_MS, (groupId) => switchGroupRef.current(groupId))
  );
  useEffect(() => () => dwell.cancel(), [dwell]);

  // A tab moves from the keyboard through its menu (Move left/right, Move to
  // window); the announcements name it by its title (#8589).
  const dnd = useDndSetup({
    pointer: POINTER_SENSOR_OPTIONS,
    keyboardRoute: DND_KEYBOARD_ROUTE.menu,
    nameOf: (item) => {
      const tabId = dndId(item.id);
      return findLeafByTab(rootPanel, tabId)?.tabs.find((t) => t.id === tabId)?.title;
    },
  });

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const tabId = dndId(event.active.id);
      const leaf = findLeafByTab(rootPanel, tabId);
      if (!leaf) return;
      const tab = leaf.tabs.find((t) => t.id === tabId);
      if (tab) {
        setActiveDragTab(tab);
        setDraggingTabId(tabId);
        setDragGroupId(activeTabGroupId);
      }
    },
    [rootPanel, setDraggingTabId, activeTabGroupId]
  );

  // Track the chip under the pointer for the dwell switch (#6201). The chips
  // live outside every DndContext, so they are found by hit-testing the
  // pointer, as a drop on them is.
  const handleDragMove = useCallback(
    (event: DragMoveEvent) => {
      const ae = asPointerEvent(event.activatorEvent);
      if (!ae || typeof document.elementsFromPoint !== "function") return;
      const x = ae.clientX + event.delta.x;
      const y = ae.clientY + event.delta.y;
      const chip = describePointerHits(document.elementsFromPoint(x, y)).find(
        (hit) => hit.tabGroupId !== null
      );
      const target = chip?.tabGroupId ?? null;
      dwell.hover(target !== null && target !== activeTabGroupId ? target : null);
    },
    [dwell, activeTabGroupId]
  );

  // A drag can end without a drop: Escape, a window resize, or the window being
  // hidden all make dnd-kit cancel instead of calling onDragEnd. Clear the drag
  // state either way so no ghost overlay or "dragging" flag survives (MT-NIN-07).
  const handleDragCancel = useCallback(() => {
    dwell.cancel();
    setActiveDragTab(null);
    setDraggingTabId(null);
    setDragGroupId(null);
  }, [setDraggingTabId, dwell]);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      dwell.cancel();
      setActiveDragTab(null);
      setDraggingTabId(null);
      setDragGroupId(null);
      const { active, over } = event;
      // A dwell switched the view mid-drag (#6201): the source group's
      // droppables are hidden, so the drop reads what is under the pointer.
      const switched = dragGroupId !== null && dragGroupId !== activeTabGroupId;

      const tabId = dndId(active.id);
      const fromPanelId = readDndPanelId(active.data.current);

      // The release point: the activating pointer position plus the drag delta.
      // Outside the viewport it means the tab was torn off the window (#4916).
      const ae = asPointerEvent(event.activatorEvent);
      const dropPoint: Point | null = ae
        ? { x: ae.clientX + event.delta.x, y: ae.clientY + event.delta.y }
        : null;
      const viewport = { width: window.innerWidth, height: window.innerHeight };

      // Drops outside every registered droppable may still land on targets
      // outside the DndContext (group chips, the new-group button). Use
      // elementsFromPoint (plural) to look through the DragOverlay, which may sit
      // at the same coordinates and would block elementFromPoint.
      let pointerHits: PointerHit[] = [];
      if ((!over || switched) && dropPoint && !isOutsideViewport(dropPoint, viewport)) {
        pointerHits = describePointerHits(document.elementsFromPoint(dropPoint.x, dropPoint.y));
      }

      const action = resolveTabDrop({
        tabId,
        fromPanelId,
        overId: over ? dndId(over.id) : null,
        overPanelId: over ? readDndPanelId(over.data.current) : undefined,
        rootPanel,
        pointerHits,
        dropPoint,
        viewport,
        dragGroupId: dragGroupId ?? undefined,
        activeGroupId: activeTabGroupId,
      });
      if (!fromPanelId) return;
      // A tab whose menu offers no "Move to new window" is not torn off either
      // (#7061): the gesture never does what the menu does not offer.
      if (action.kind === "tearOff") {
        const dragged = findLeafByTab(rootPanel, tabId)?.tabs.find((t) => t.id === tabId);
        if (dragged && !canMoveTabToWindow(dragged)) return;
      }
      dispatchTabDrop(action, tabId, fromPanelId, {
        moveTabToGroup,
        addTabGroupWithTab,
        splitPanelWithTab,
        moveTab,
        reorderTabs,
        tearOffTab: (id, panelId, point) => tearOffTab(id, panelId, point, liveTearOffOps()),
        moveTabToGroupPanel,
      });
    },
    [
      dwell,
      dragGroupId,
      activeTabGroupId,
      moveTabToGroupPanel,
      rootPanel,
      addTabGroupWithTab,
      reorderTabs,
      moveTab,
      splitPanelWithTab,
      moveTabToGroup,
      setDraggingTabId,
    ]
  );

  if (windowEmpty) {
    return (
      <div className="split-view-groups">
        <EmptyWindowState />
      </div>
    );
  }

  return (
    <div className="split-view-groups">
      {/* Every network tool tab's panel, rendered once; slots show it (#6873). */}
      <NetworkToolHost />
      {tabGroups.map((group) => {
        const isActive = group.id === activeTabGroupId;
        // The group that owns the drag in flight, else the visible one (#6201).
        const ownsDrag = group.id === (dragGroupId ?? activeTabGroupId);
        // Active group: use live rootPanel state (always up-to-date).
        // Inactive groups: use saved rootPanel from tabGroups (preserved on switch).
        const panelTree = groupRenderTree(group, rootPanel, activeTabGroupId);
        return (
          <div
            key={group.id}
            className={`split-view-group${isActive ? " split-view-group--active" : ""}`}
          >
            {/* Each group has its own DndContext.
                Inactive groups' DndContexts are needed to satisfy @dnd-kit hooks
                (SortableContext in TabBar, useDroppable in PanelDropZone) but
                receive no events since their container is display:none. */}
            <DndContext
              {...dnd}
              onDragStart={isActive ? handleDragStart : undefined}
              onDragMove={ownsDrag ? handleDragMove : undefined}
              onDragEnd={ownsDrag ? handleDragEnd : undefined}
              onDragCancel={ownsDrag ? handleDragCancel : undefined}
            >
              <PanePositionsProvider root={panelTree}>
                <PanelNodeRenderer
                  node={panelTree}
                  setActivePanel={isActive ? setActivePanel : () => {}}
                  activeDragTab={isActive ? activeDragTab : null}
                />
              </PanePositionsProvider>
              {/* In the body, not the group: the source group hides when a dwell
                  shows another one, and the dragged tab must stay visible (#6201). */}
              {ownsDrag &&
                createPortal(
                  // The chip stays fully inside the window (#7936).
                  <DragOverlay
                    dropAnimation={null}
                    modifiers={DRAG_CHIP_MODIFIERS}
                    className={DRAG_OVERLAY_CLASS}
                  >
                    {activeDragTab && <TabDragOverlay tab={activeDragTab} />}
                  </DragOverlay>,
                  document.body
                )}
            </DndContext>
          </div>
        );
      })}
      {zoomedTabId && zoomedTab && (
        <ZoomOverlay
          title={zoomedTabTitle}
          onClose={dismissZoom}
          icon={<TabKindGlyph tab={zoomedTab} size={ICON_SIZE.sm} />}
          menu={
            // The tab's own item list, the one its strip menu renders minus the
            // strip-only items (#9032): Restore panel, Close tab and key hints.
            <TerminalTabMenuSection
              tab={zoomedTab}
              horizontalScrolling={tabHorizontalScrollingZoom[zoomedTabId] ?? false}
              onToggleHorizontalScrolling={() =>
                setTabHorizontalScrollingZoom(
                  zoomedTabId,
                  !(tabHorizontalScrollingZoom[zoomedTabId] ?? false)
                )
              }
              onRename={() => setZoomRenameOpen(true)}
              onSetColor={() => setZoomColorPickerOpen(true)}
              onClose={() => requestTabClose(zoomedTab, zoomedTab.panelId, "pointer")}
            />
          }
        >
          <PanelErrorBoundary label={`zoom ${zoomedTabId}`} tabTitle={zoomedTabTitle}>
            {/* The zoom overlay shows exactly one tab, so a single Suspense
                    boundary covers whichever lazy surface (settings, editors, network
                    tools, remote desktop, …) is fetched on first open. */}
            <Suspense fallback={<LazyPanelFallback />}>
              {zoomedTab.contentType === "terminal" &&
              terminalConnectPhase(
                {
                  terminalConnecting,
                  terminalSpawnErrors,
                  terminalAutoRetryCount: terminalAutoRetryCountZoom,
                  terminalWaitingForAgent: terminalWaitingForAgentZoom,
                  terminalReattaching: terminalReattachingZoom,
                },
                zoomedTabId
              ) !== null ? (
                <TerminalConnectionOverlay
                  key={`zoom-${zoomedTabId}`}
                  tabId={zoomedTabId}
                  panelId={zoomedTab.panelId}
                  tabTitle={zoomedTab.title}
                  isVisible={true}
                  {...connectOverlayIdentity(zoomedTab.config)}
                  containerImage={containerImageOf(zoomedTab.config)}
                  jumpHosts={getJumpHosts(zoomedTab.config)}
                  connectionId={zoomedTab.connectionId}
                />
              ) : zoomedTab.contentType === "terminal" ? (
                // The zoomed terminal gets the same right-click menu as the
                // in-panel one (#4915) — previously only the title's tab menu.
                <TerminalContextMenu
                  tabId={zoomedTabId}
                  tab={zoomedTab}
                  onClose={() => requestTabClose(zoomedTab, zoomedTab.panelId, "pointer")}
                  serialSessionId={
                    isSerialTerminalTab(zoomedTab, serialLineStates) ? zoomedTab.sessionId : null
                  }
                  quickAction={zoomQuickAction}
                  triggerTestId={`zoom-terminal-context-trigger-${zoomedTabId}`}
                  className="terminal-context-trigger"
                  horizontalScrolling={tabHorizontalScrollingZoom[zoomedTabId] ?? false}
                  onToggleHorizontalScrolling={() =>
                    setTabHorizontalScrollingZoom(
                      zoomedTabId,
                      !(tabHorizontalScrollingZoom[zoomedTabId] ?? false)
                    )
                  }
                  onRename={() => setZoomRenameOpen(true)}
                  onSetColor={() => setZoomColorPickerOpen(true)}
                >
                  <TerminalSearchBar tabId={zoomedTabId} />
                  {/* key forces a fresh mount on each zoomed-tab change so the
                      adoption lifecycle always matches the initial-zoom case. */}
                  <TerminalSlot
                    key={`zoom-slot-${zoomedTabId}`}
                    tabId={zoomedTabId}
                    isVisible={true}
                  />
                </TerminalContextMenu>
              ) : zoomedTab.contentType === "settings" ? (
                <SettingsPanel tabId={zoomedTabId} isVisible={true} />
              ) : zoomedTab.contentType === "log-viewer" ? (
                <LogViewer isVisible={true} />
              ) : zoomedTab.contentType === "editor" && zoomedTab.editorMeta ? (
                <RemoteEditorGate key={`zoom-${zoomedTabId}`} tabId={zoomedTabId}>
                  <FileEditor tabId={zoomedTabId} meta={zoomedTab.editorMeta} isVisible={true} />
                </RemoteEditorGate>
              ) : zoomedTab.contentType === "connection-editor" &&
                zoomedTab.connectionEditorMeta ? (
                <ConnectionEditor
                  key={`zoom-${zoomedTabId}`}
                  tabId={zoomedTabId}
                  meta={zoomedTab.connectionEditorMeta}
                  isVisible={true}
                />
              ) : zoomedTab.contentType === "tunnel-editor" && zoomedTab.tunnelEditorMeta ? (
                <TunnelEditor
                  key={`zoom-${zoomedTabId}`}
                  tabId={zoomedTabId}
                  meta={zoomedTab.tunnelEditorMeta}
                  isVisible={true}
                />
              ) : zoomedTab.contentType === "server-editor" && zoomedTab.serverEditorMeta ? (
                <FileServerEditor
                  key={`zoom-${zoomedTabId}`}
                  tabId={zoomedTabId}
                  meta={zoomedTab.serverEditorMeta}
                  isVisible={true}
                />
              ) : zoomedTab.contentType === "workspace-editor" && zoomedTab.workspaceEditorMeta ? (
                <WorkspaceEditor
                  key={`zoom-${zoomedTabId}`}
                  tabId={zoomedTabId}
                  meta={zoomedTab.workspaceEditorMeta}
                  isVisible={true}
                />
              ) : zoomedTab.contentType === "network-diagnostic" &&
                zoomedTab.networkDiagnosticMeta ? (
                // The zoom shows the tab's live tool, not a fresh copy (#6873).
                <NetworkToolSlot key={`zoom-${zoomedTabId}`} tabId={zoomedTabId} isVisible={true} />
              ) : zoomedTab.contentType === "transfer-view" && zoomedTab.transferViewMeta ? (
                <TransferView
                  key={`zoom-${zoomedTabId}`}
                  tabId={zoomedTabId}
                  meta={zoomedTab.transferViewMeta}
                  isVisible={true}
                />
              ) : zoomedTab.contentType === "plugin-detail" && zoomedTab.pluginDetailMeta ? (
                <PluginDetailPanel
                  key={`zoom-${zoomedTabId}`}
                  meta={zoomedTab.pluginDetailMeta}
                  isVisible={true}
                />
              ) : zoomedTab.contentType === "agent-error" && zoomedTab.agentErrorMeta ? (
                <AgentErrorTab
                  key={`zoom-${zoomedTabId}`}
                  tabId={zoomedTabId}
                  meta={zoomedTab.agentErrorMeta}
                  isVisible={true}
                />
              ) : zoomedTab.contentType === "file-browser" ? (
                <ConnectOnShowGate key={`zoom-${zoomedTabId}`} tabId={zoomedTabId} isVisible>
                  <FileBrowserTab tabId={zoomedTabId} isVisible={true} />
                </ConnectOnShowGate>
              ) : zoomedTab.contentType === "remote-desktop" ? (
                <ConnectOnShowGate key={`zoom-${zoomedTabId}`} tabId={zoomedTabId} isVisible>
                  <RemoteDesktopTab tabId={zoomedTabId} isVisible={true} />
                </ConnectOnShowGate>
              ) : null}
            </Suspense>
          </PanelErrorBoundary>
        </ZoomOverlay>
      )}
      {zoomedTabId && (
        <>
          <ColorPickerDialog
            open={zoomColorPickerOpen}
            onOpenChange={(open) => {
              if (!open) setZoomColorPickerOpen(false);
            }}
            currentColor={tabColorsZoom[zoomedTabId]}
            onColorChange={(color) => setTabColorZoom(zoomedTabId, color)}
          />
          <RenameDialog
            open={zoomRenameOpen}
            onOpenChange={(open) => {
              if (!open) setZoomRenameOpen(false);
            }}
            currentTitle={zoomedTab?.title ?? ""}
            emptyTitle={zoomedTab?.autoTitle ?? zoomedTab?.title ?? ""}
            onRename={(newTitle) => {
              renameTabZoom(zoomedTabId, newTitle);
              setZoomRenameOpen(false);
            }}
          />
        </>
      )}
    </div>
  );
}

interface PanelNodeRendererProps {
  node: PanelNode;
  setActivePanel: (panelId: string) => void;
  activeDragTab: TerminalTab | null;
}

function PanelNodeRenderer({ node, setActivePanel, activeDragTab }: PanelNodeRendererProps) {
  // Hook is read unconditionally (before the leaf/split branch) so a node that
  // flips between leaf and split across renders keeps a stable hook order.
  const setPanelSizes = useAppStore((s) => s.setPanelSizes);
  const panePositions = usePanePositions();
  const groupRef = useGroupRef();
  const splitId = node.type === "split" ? node.id : null;

  // Apply a new layout to this split's live group (#7062). The group reads its
  // sizes only on mount, so evening out goes through its handle; the group then
  // reports the settled layout to `onLayoutChanged`, which persists it.
  const applyLayout = useCallback(
    (even: (layout: PanelLayout) => PanelLayout | null): void => {
      const group = groupRef.current;
      if (!group) return;
      const next = even(group.getLayout());
      if (next) group.setLayout(next);
    },
    [groupRef]
  );

  // "Even out panels" (#7062): the command names the splits of the active group.
  useEffect(() => {
    if (!splitId) return;
    const onEvenOut = (e: Event) => {
      const ids = (e as CustomEvent<EvenOutPanelsDetail>).detail?.splitIds ?? [];
      if (ids.includes(splitId)) applyLayout(evenLayout);
    };
    window.addEventListener(EVEN_OUT_PANELS_EVENT, onEvenOut);
    return () => window.removeEventListener(EVEN_OUT_PANELS_EVENT, onEvenOut);
  }, [splitId, applyLayout]);

  // "Grow / Shrink panel width / height" (#8865): the command names this split
  // and its child holding the active panel. The step and the floor are pixels
  // (PANEL_RESIZE_STEP_PX, PANEL_MIN_SIZE), so they convert through the
  // group's current length along its axis.
  const groupElementRef = useRef<HTMLDivElement | null>(null);
  const splitDirection = node.type === "split" ? node.direction : null;
  const childOrder = node.type === "split" ? node.children.map((c) => c.id).join("\n") : "";
  useEffect(() => {
    if (!splitId || !splitDirection) return;
    const orientation = splitDirection === "horizontal" ? "horizontal" : "vertical";
    const order = childOrder.split("\n");
    const onResize = (e: Event) => {
      const detail = (e as CustomEvent<ResizePanelDetail>).detail;
      if (!detail || detail.splitId !== splitId) return;
      const group = groupRef.current;
      if (!group) return;
      const el = groupElementRef.current;
      const groupPx = el ? (orientation === "horizontal" ? el.offsetWidth : el.offsetHeight) : 0;
      const { step, min } = resizeStepPercent(groupPx, orientation);
      const next = resizeLayout(
        group.getLayout(),
        order,
        detail.childId,
        detail.grow ? step : -step,
        min
      );
      const dimension = orientation === "horizontal" ? "width" : "height";
      if (!next) {
        announce(`Panel ${dimension} can't ${detail.grow ? "grow" : "shrink"} further`, "polite", {
          key: "panel-resize",
        });
        return;
      }
      group.setLayout(next);
      announce(`Panel ${dimension}: ${Math.round(next[detail.childId])} %`, "polite", {
        key: "panel-resize",
      });
    };
    window.addEventListener(RESIZE_PANEL_EVENT, onResize);
    return () => window.removeEventListener(RESIZE_PANEL_EVENT, onResize);
  }, [splitId, splitDirection, childOrder, groupRef]);

  if (node.type === "leaf") {
    // Per-panel boundary (#2069): a render throw in one leaf is caught here and
    // shown as a localized fallback, so it cannot propagate to the app-wide
    // boundary and tear down the sibling panels' live sessions.
    return (
      <PanelErrorBoundary
        label={`panel ${node.id}`}
        tabTitle={node.tabs.find((t) => t.id === node.activeTabId)?.title}
      >
        <LeafPanelView panel={node} setActivePanel={setActivePanel} activeDragTab={activeDragTab} />
      </PanelErrorBoundary>
    );
  }

  const split = node;
  const orientation = split.direction === "horizontal" ? "horizontal" : "vertical";

  // Persist a resize-handle drag (#2188). `onLayoutChanged` reports the settled
  // layout as an id→percentage map; map it back to child order and route through
  // `setPanelSizes` (→ `layout.resize` intent, with a local fallback). Skip when
  // the layout is unchanged from what is already stored (the initial equal split,
  // or a re-fire with the same sizes) so mounts do not churn the tree/backend.
  const handleLayoutChanged = (layout: Record<string, number>): void => {
    const next = split.children.map((c) => layout[c.id]);
    // Sanity guard: a missing, non-finite or negative size is never a real
    // layout, and persisting it would corrupt the stored split (#5171).
    if (!next.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) return;
    const prev = split.sizes ?? split.children.map(() => 100 / split.children.length);
    const normPrev = normalizeSizes(prev);
    const normNext = normalizeSizes(next);
    if (normNext.every((n, i) => Math.abs(n - normPrev[i]) < 0.5)) return;
    setPanelSizes(split.id, next);
  };

  return (
    <Group
      orientation={orientation}
      className="split-view"
      groupRef={groupRef}
      elementRef={groupElementRef}
      onLayoutChanged={handleLayoutChanged}
    >
      {split.children.map((child, index) => (
        <SplitChild
          key={child.id}
          id={child.id}
          index={index}
          orientation={orientation}
          defaultSize={split.sizes?.[index]}
          onEvenOut={
            index > 0
              ? () =>
                  applyLayout((layout) =>
                    evenNeighbours(layout, split.children[index - 1].id, child.id)
                  )
              : undefined
          }
          handleLabel={
            index > 0 ? separatorLabel(split.children[index - 1], child, panePositions) : ""
          }
        >
          <PanelNodeRenderer
            node={child}
            setActivePanel={setActivePanel}
            activeDragTab={activeDragTab}
          />
        </SplitChild>
      ))}
    </Group>
  );
}

/** The resize handle's hint, shown in the shared Tooltip on hover and focus (#9917). */
const RESIZE_HANDLE_HINT =
  "Drag to resize, double-click to even out. When focused, the arrow keys resize it.";

/**
 * A `Separator` the shared `Tooltip` can wrap (#9917). The Tooltip's trigger
 * hands its child a `ref` and `onFocus`/`onBlur`, but `Separator` takes its
 * ref as `elementRef` and sets its own `onFocus`/`onBlur` over any passed in.
 * So the ref goes to `elementRef`, and focus is caught in the capture phase,
 * which the separator leaves alone: keyboard focus then shows the hint too.
 */
const TooltipSeparator = forwardRef<HTMLDivElement, ComponentProps<typeof Separator>>(
  function TooltipSeparator({ onFocus, onBlur, ...props }, ref) {
    return (
      <Separator {...props} elementRef={ref} onFocusCapture={onFocus} onBlurCapture={onBlur} />
    );
  }
);

function SplitChild({
  id,
  index,
  orientation,
  defaultSize,
  onEvenOut,
  handleLabel,
  children,
}: {
  id: string;
  index: number;
  /** The group's orientation; it picks the pixel minimum size (#7062). */
  orientation: "horizontal" | "vertical";
  defaultSize?: number;
  /** Evens out the two panels beside the handle before this child (#7062). */
  onEvenOut?: () => void;
  /** The accessible name of the resize handle before this child (#6594). */
  handleLabel: string;
  children: React.ReactNode;
}) {
  return (
    <>
      {index > 0 && (
        // react-resizable-panels renders a Separator's `data-testid` from its `id`
        // (a generated one when unset), overriding a passed `data-testid` — so the
        // stable test id is set through `id`, keyed by the panel that follows it.
        <Tooltip
          content={RESIZE_HANDLE_HINT}
          side={orientation === "horizontal" ? "right" : "bottom"}
        >
          <TooltipSeparator
            id={`split-view-resize-handle-${id}`}
            // The app's one handle look (#10050): `.resize-handle`, as the
            // sidebar's and the Transfers panel's edges wear it.
            className="resize-handle split-view__resize-handle"
            data-testid={`split-view-resize-handle-${id}`}
            aria-label={handleLabel}
            // The library's own double-click resets a panel to its mount size;
            // here it evens out the two panels beside the handle instead (#7062).
            disableDoubleClick
            onDoubleClick={onEvenOut}
          />
        </Tooltip>
      )}
      {/* A pixel floor (#7062): a percentage one shrinks with the window. */}
      <Panel id={id} minSize={PANEL_MIN_SIZE[orientation]} defaultSize={defaultSize}>
        {children}
      </Panel>
    </>
  );
}

interface LeafPanelViewProps {
  panel: LeafPanel;
  setActivePanel: (panelId: string) => void;
  activeDragTab: TerminalTab | null;
}

function LeafPanelView({ panel, setActivePanel, activeDragTab }: LeafPanelViewProps) {
  // Determine if edge drop zones should be hidden:
  // Hide edges on source panel if it has only 1 tab (dragging it out would leave it empty)
  const hideEdges =
    activeDragTab !== null && activeDragTab.panelId === panel.id && panel.tabs.length <= 1;
  // The drag offers only the splits the drop would make (#9034).
  const sizeRef = usePanelSizeReport(panel.id);
  const splittable = {
    horizontal: usePanelSplitRefusal(panel.id, "horizontal") === null,
    vertical: usePanelSplitRefusal(panel.id, "vertical") === null,
  };

  const zoomedTabId = useAppStore((s) => s.zoomedTabId);
  // The panel's inline tab rename (#7929): the strip shows the field, and the
  // terminal's own menu starts it there too.
  const tabRenaming = useTabInlineRename();
  // Serial line levels: an agent-hosted serial tab gets its serial menu rows
  // once its agent reported them (#6761); the shown tab asks for them.
  const serialLineStates = useSerialLineStore((s) => s.states);
  const shownTab = panel.tabs.find((t) => t.id === panel.activeTabId);
  useEffect(() => {
    probeAgentSerialLine(shownTab);
  }, [shownTab]);
  const tabHorizontalScrolling = useAppStore((s) => s.tabHorizontalScrolling);
  const setTabHorizontalScrolling = useAppStore((s) => s.setTabHorizontalScrolling);
  const tabColors = useAppStore((s) => s.tabColors);
  const setTabColor = useAppStore((s) => s.setTabColor);
  const terminalSpawnErrors = useAppStore((s) => s.terminalSpawnErrors);
  // Connecting flags sourced from the authoritative `session-lifecycle` region
  // (#2205).
  const { terminalConnecting } = useProjectedSessionLifecycleMaps();
  const terminalAutoRetryCount = useAppStore((s) => s.terminalAutoRetryCount);
  const terminalWaitingForAgent = useAppStore((s) => s.terminalWaitingForAgent);
  const terminalReattaching = useAppStore((s) => s.terminalReattaching);
  const useQuickAction = useTerminalQuickActionMode();

  // Broadcast panel ring (#1957): drawn from the visible tab's broadcast role
  // (#9114), the one decision every broadcast cue shares, so the ring tracks
  // what the user sees and a member that is not connected is dashed.
  const panelBroadcastClass = broadcastPanelClass(useBroadcastRoles().roleOf(panel.activeTabId));

  const [colorPickerTabId, setColorPickerTabId] = useState<string | null>(null);

  // OS file drop is scoped per pane: a path dropped onto this panel is inserted
  // into the session of the tab shown here, so each open connection is its own
  // drop target rather than the whole terminal area being a single zone.
  const { terminalAreaRef, isFileDragOver, rowDragOver, panelSessionId } = usePaneFileDrop(panel);

  // A pane of a split is a named group, "Pane 2 of 3", so moving between panes
  // says where focus landed; a lone pane stays silent (#6594).
  const paneName = paneLabel(usePanePosition(panel.id));
  const isActivePane = useActivePanelId() === panel.id;
  // With several panes the active one is framed and its tab strip tinted
  // (#7062), so the pane the toolbar acts on shows at a glance.
  const panelClass = [
    "split-view__panel-content",
    paneName && isActivePane ? "split-view__panel-content--active" : "",
    panelBroadcastClass,
  ]
    .filter(Boolean)
    .join(" ");

  // The active pane follows the user (#10044): any pointer press (right-click
  // included) and any focus move into the pane make it the active one, so the
  // frame, the toolbar and the tab shortcuts act where the user is working.
  // Only the pane's own DOM counts: React bubbles events of a menu or dialog
  // portalled out of the pane through here too, and those must not move it.
  const activateFrom = (e: SyntheticEvent<HTMLDivElement>) => {
    if (isActivePane) return;
    if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
    setActivePanel(panel.id);
  };

  return (
    <div
      className={panelClass}
      // Overlay host (#4331): a tab's connection-state overlay may move focus to
      // its primary action from within this panel (tab bar, terminal), never
      // from another panel, the sidebar or a dialog.
      data-overlay-host
      data-testid={`panel-content-${panel.id}`}
      ref={sizeRef}
      // Not a control: a press or focus anywhere in the panel makes it the
      // active one (#10044), so Tab, F6 and the pane shortcuts activate it too.
      role={paneName ? "group" : "presentation"}
      aria-label={paneName ?? undefined}
      aria-current={paneName && isActivePane ? "true" : undefined}
      onPointerDownCapture={activateFrom}
      onFocusCapture={activateFrom}
    >
      <TabBar panelId={panel.id} tabs={panel.tabs} renaming={tabRenaming} />
      <div className="split-view__terminal-area" ref={terminalAreaRef}>
        {(isFileDragOver || rowDragOver === "valid") && panelSessionId && (
          <div
            className="split-view__file-drag-overlay"
            data-testid={`panel-file-drag-overlay-${panel.id}`}
          >
            <FileInput size={ICON_SIZE.xl} />
            <span>Drop to insert path</span>
          </div>
        )}
        {rowDragOver === "invalid" && !isFileDragOver && panelSessionId && (
          <div
            className="split-view__file-drag-overlay split-view__file-drag-overlay--refused"
            data-testid={`panel-file-drag-refused-${panel.id}`}
          />
        )}
        {panel.tabs.length === 0 && (
          // The same next steps as an empty window, compact, for this panel (#6162).
          <div className="split-view__empty-panel" data-testid="split-view-empty">
            <EmptyWindowState panelId={panel.id} />
          </div>
        )}
        {panel.tabs.map((tab) => (
          // Each tab's content is the panel its tab controls (#6594); the
          // wrapper takes no box (`display: contents`), so layout is unchanged.
          <div
            key={tab.id}
            className="split-view__tabpanel"
            role="tabpanel"
            id={sessionTabPanelId(tab.id)}
            aria-labelledby={sessionTabId(tab.id)}
          >
            {tab.contentType === "settings" ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <SettingsPanel
                  tabId={tab.id}
                  isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                />
              </Suspense>
            ) : tab.contentType === "log-viewer" ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <LogViewer isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id} />
              </Suspense>
            ) : tab.contentType === "editor" && tab.editorMeta ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <RemoteEditorGate tabId={tab.id}>
                  <FileEditor
                    tabId={tab.id}
                    meta={tab.editorMeta}
                    isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                    // While this tab is zoomed, the zoom overlay mounts the authoritative
                    // FileEditor for it, on the same Monaco model. This in-panel copy stays
                    // mounted but goes dormant so it does not run a second OS file watch or
                    // fight the overlay for the global editor status bar; the overlay hands
                    // its buffer back when it closes (#9227).
                    supersededByZoom={zoomedTabId === tab.id}
                  />
                </RemoteEditorGate>
              </Suspense>
            ) : tab.contentType === "connection-editor" && tab.connectionEditorMeta ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <ConnectionEditor
                  tabId={tab.id}
                  meta={tab.connectionEditorMeta}
                  isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                />
              </Suspense>
            ) : tab.contentType === "tunnel-editor" && tab.tunnelEditorMeta ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <TunnelEditor
                  tabId={tab.id}
                  meta={tab.tunnelEditorMeta}
                  isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                />
              </Suspense>
            ) : tab.contentType === "server-editor" && tab.serverEditorMeta ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <FileServerEditor
                  tabId={tab.id}
                  meta={tab.serverEditorMeta}
                  isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                />
              </Suspense>
            ) : tab.contentType === "workspace-editor" && tab.workspaceEditorMeta ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <WorkspaceEditor
                  tabId={tab.id}
                  meta={tab.workspaceEditorMeta}
                  isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                />
              </Suspense>
            ) : tab.contentType === "network-diagnostic" && tab.networkDiagnosticMeta ? (
              <NetworkToolSlot
                key={tab.id}
                tabId={tab.id}
                isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
              />
            ) : tab.contentType === "transfer-view" && tab.transferViewMeta ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <TransferView
                  tabId={tab.id}
                  meta={tab.transferViewMeta}
                  isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                />
              </Suspense>
            ) : tab.contentType === "plugin-detail" && tab.pluginDetailMeta ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <PluginDetailPanel
                  meta={tab.pluginDetailMeta}
                  isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                />
              </Suspense>
            ) : tab.contentType === "agent-error" && tab.agentErrorMeta ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <AgentErrorTab
                  tabId={tab.id}
                  meta={tab.agentErrorMeta}
                  isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                />
              </Suspense>
            ) : tab.contentType === "file-browser" ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <ConnectOnShowGate
                  tabId={tab.id}
                  isVisible={tab.id === panel.activeTabId || zoomedTabId === tab.id}
                >
                  <FileBrowserTab
                    tabId={tab.id}
                    isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                  />
                </ConnectOnShowGate>
              </Suspense>
            ) : tab.contentType === "remote-desktop" ? (
              <Suspense key={tab.id} fallback={<LazyPanelFallback />}>
                <ConnectOnShowGate
                  tabId={tab.id}
                  isVisible={tab.id === panel.activeTabId || zoomedTabId === tab.id}
                >
                  <RemoteDesktopTab
                    tabId={tab.id}
                    isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                  />
                </ConnectOnShowGate>
              </Suspense>
            ) : tab.contentType === "terminal" &&
              terminalConnectPhase(
                {
                  terminalConnecting,
                  terminalSpawnErrors,
                  terminalAutoRetryCount,
                  terminalWaitingForAgent,
                  terminalReattaching,
                },
                tab.id
              ) !== null ? (
              <TerminalConnectionOverlay
                key={tab.id}
                tabId={tab.id}
                panelId={panel.id}
                tabTitle={tab.title}
                isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                {...connectOverlayIdentity(tab.config)}
                containerImage={containerImageOf(tab.config)}
                jumpHosts={getJumpHosts(tab.config)}
                connectionId={tab.connectionId}
              />
            ) : (
              <TerminalContextMenu
                key={tab.id}
                tabId={tab.id}
                tab={tab}
                onClose={() => requestTabClose(tab, panel.id, "pointer")}
                serialSessionId={isSerialTerminalTab(tab, serialLineStates) ? tab.sessionId : null}
                quickAction={useQuickAction}
                triggerTestId={`terminal-context-trigger-${tab.id}`}
                className={
                  tab.id === panel.activeTabId
                    ? "terminal-context-trigger"
                    : "terminal-context-trigger terminal-context-trigger--hidden"
                }
                horizontalScrolling={tabHorizontalScrolling[tab.id] ?? false}
                onToggleHorizontalScrolling={() =>
                  setTabHorizontalScrolling(tab.id, !(tabHorizontalScrolling[tab.id] ?? false))
                }
                onRename={() => tabRenaming.start(tab.id)}
                onSetColor={() => setColorPickerTabId(tab.id)}
                panelId={panel.id}
              >
                <TerminalSearchBar tabId={tab.id} />
                <TerminalSlot
                  key={`ts-${tab.id}-${zoomedTabId === tab.id ? "z" : "n"}`}
                  tabId={tab.id}
                  isVisible={tab.id === panel.activeTabId && zoomedTabId !== tab.id}
                  takeFocusOnShow={!paneName || isActivePane}
                />
              </TerminalContextMenu>
            )}
          </div>
        ))}
        {activeDragTab && (
          <PanelDropZone panelId={panel.id} hideEdges={hideEdges} splittable={splittable} />
        )}
      </div>
      <ColorPickerDialog
        open={colorPickerTabId !== null}
        onOpenChange={(open) => {
          if (!open) setColorPickerTabId(null);
        }}
        currentColor={colorPickerTabId ? tabColors[colorPickerTabId] : undefined}
        onColorChange={(color) => {
          if (colorPickerTabId) setTabColor(colorPickerTabId, color);
        }}
      />
    </div>
  );
}

/**
 * Lightweight slot that adopts a terminal's DOM element from the registry.
 * When a tab moves between panels, the old slot parks the element and the new slot adopts it —
 * preserving the xterm instance, PTY session, and all terminal content.
 */
interface TerminalSlotProps {
  tabId: string;
  isVisible: boolean;
  /**
   * Whether the terminal takes focus when it is shown (default true). A pane
   * that is not the active one of its split leaves focus where it is: focus
   * entering a pane makes it active (#10044), so a background pane's terminal
   * shown on restore must not take over the active pane.
   */
  takeFocusOnShow?: boolean;
}

export function TerminalSlot({ tabId, isVisible, takeFocusOnShow = true }: TerminalSlotProps) {
  const slotRef = useRef<HTMLDivElement>(null);
  const takeFocusOnShowRef = useRef(takeFocusOnShow);
  takeFocusOnShowRef.current = takeFocusOnShow;
  const { getElement, onRegister, focusTerminal, fitTerminal, parkingRef, clearTerminal } =
    useTerminalRegistry();
  const tabColor = useAppStore((s) => s.tabColors[tabId]);
  const isViewMode = useAppStore((s) => s.terminalViewMode[tabId] ?? false);
  // Render cut (#2205 PR-A / #2204 / #2625): the reconnect flag and the exited
  // **mount** gate are sourced purely from the projected `session-lifecycle` region.
  const lifecycle = useProjectedSessionLifecycle(tabId);
  const isReconnecting = lifecycle.reconnecting;
  // #2625: the overlay/view-mode mount gate, derived purely from the region's
  // terminal statuses / `exit` metadata (the per-client slice was deleted).
  const isExited = lifecycle.exited;
  // Another desktop/window took this session over — show the sticky
  // "Taken over" overlay with Reclaim (it supersedes every disconnect variant).
  const isDesktopEvicted = lifecycle.evicted;
  // #3368: another *window* of this app took the session over — the same sticky
  // "Taken over" treatment, window-local (the region is per desktop).
  const windowEviction = useWindowEviction(tabId);
  const windowEvictedSessionId = useAppStore((s) => s.tabContent[tabId]?.sessionId ?? null);
  const isEvicted = isDesktopEvicted || windowEviction !== null;
  // Agentless resilient reconnect (#1962): the backoff countdown overlay must
  // show even after the first attempt cleared the exited flag mid-loop.
  const isAutoReconnectWaiting = useSessionAutoReconnect(tabId)?.phase === "waiting";
  // #4434: an imported inline config not yet confirmed here — no terminal is
  // mounted for it (TerminalHost skips it), so show the confirmation instead.
  const isImportedConnectionHeld = useAppStore(
    (s) => s.tabContent[tabId]?.pendingImportedConnection === true
  );

  useEffect(() => {
    const slotEl = slotRef.current;
    if (!slotEl) return;

    // Capture ref value so cleanup uses the same node even if the ref changes
    const parkingEl = parkingRef.current;

    const tryAdopt = () => {
      const termEl = getElement(tabId);
      if (termEl && termEl.parentNode !== slotEl) {
        slotEl.appendChild(termEl);
        // Synchronous fit immediately after reparenting: getComputedStyle forces
        // layout so proposeDimensions() sees the new container dimensions.
        fitTerminal(tabId);
        // RAF fit as a second pass after the browser has painted the new layout.
        requestAnimationFrame(() => fitTerminal(tabId));
        return true;
      }
      return !!termEl;
    };

    // Shared teardown for both adoption paths: cancel any pending RAF
    // retry AND park the element back to the parking node if this slot currently
    // holds it. The RAF-retry branch previously only cancelled the RAF and never
    // parked the element back, so an element adopted inside the retry was left
    // orphaned in a detached slot on unmount (a DOM/xterm-instance leak).
    let rafId: number | undefined;
    const teardown = () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId);
      const termEl = getElement(tabId);
      if (termEl && termEl.parentNode === slotEl) {
        parkingEl?.appendChild(termEl);
      }
    };

    // Terminal may not be registered yet on initial render — retry once.
    if (!tryAdopt()) {
      rafId = requestAnimationFrame(() => {
        rafId = undefined;
        tryAdopt();
      });
    }

    // Adopt every element registered while this slot is mounted (#5620): a
    // reconnect re-runs the Terminal's creation effect, which disposes the old
    // xterm element and registers a fresh one in the parking node. The automatic
    // reconnect keeps this slot mounted (it shows a strip, not an overlay), so
    // without this the new element stayed parked and the pane painted blank.
    const stopListening = onRegister(tabId, () => {
      tryAdopt();
    });

    return () => {
      stopListening();
      teardown();
    };
  }, [tabId, getElement, onRegister, fitTerminal, parkingRef]);

  // An agent setup tab says when its setup is over (#5865); while it does, its
  // strip stands in for the plain session-end strip.
  const setupTab = useAgentSetupStatus((s) => s.tabs[tabId]);
  const setupNotice = isEvicted
    ? null
    : agentSetupTabNotice(setupTab, isExited ? lifecycle.exitInfo : undefined);
  const showDisconnectOverlay =
    !isEvicted &&
    setupNotice === null &&
    (isReconnecting || isAutoReconnectWaiting || (isExited && !isViewMode));
  // Read through a ref so the focus effect below keeps firing only on activation.
  // Overlays that move focus to their own primary action when this tab is
  // visible (#4331, #4514): the disconnect overlay, the "Taken over" overlays
  // and the files-only panel. The terminal-focus effect below must not pull
  // focus back into the (dead or input-paused) terminal while one is up.
  // A running reconnect renders as the non-blocking top strip (#5179), not a
  // focus-owning overlay: the terminal stays focusable so its scrollback can be
  // scrolled, selected and copied while the attempts run.
  const reconnectStripShown = isReconnecting || isAutoReconnectWaiting;
  const overlayOwnsFocus =
    (showDisconnectOverlay && !reconnectStripShown) ||
    (setupNotice !== null && isExited) ||
    isEvicted ||
    lifecycle.filesOnly;
  const overlayOwnsFocusRef = useRef(overlayOwnsFocus);
  overlayOwnsFocusRef.current = overlayOwnsFocus;

  // Focus the terminal when it becomes visible (tab activation or initial
  // creation) — unless a focus-owning overlay is up: it moves focus to its own
  // primary action (#4331, #4514), and this parent effect would otherwise run
  // after it and pull focus back into the terminal.
  useEffect(() => {
    if (!isVisible || overlayOwnsFocusRef.current || !takeFocusOnShowRef.current) return;
    // Mounted because a reconnect the user started from an overlay (Retry,
    // Reconnect, Start New Shell) succeeded (#4513): the overlay held focus, so
    // return it to the terminal — but never take it from a dialog or another
    // panel the user moved to while the session was connecting.
    if (consumeTerminalRefocusPending(tabId)) {
      if (slotRef.current && isFocusUnclaimed(slotRef.current)) focusTerminal(tabId);
      return;
    }
    // A menu the user opened while this tab was still mounting keeps focus
    // (#9627): taking it would close the menu's open submenu.
    if (isFocusInOpenMenu()) return;
    focusTerminal(tabId);
  }, [isVisible, tabId, focusTerminal]);

  // The disconnect overlay closed in place because the session came back
  // (#4513): its primary action held focus and has just left the DOM, so return
  // focus to the terminal when it is unclaimed (body or still in this panel).
  const sessionBack = !isEvicted && !isExited && !isReconnecting && !isAutoReconnectWaiting;
  const prevShowDisconnectOverlayRef = useRef(showDisconnectOverlay);
  useEffect(() => {
    const wasShown = prevShowDisconnectOverlayRef.current;
    prevShowDisconnectOverlayRef.current = showDisconnectOverlay;
    if (!wasShown || showDisconnectOverlay || !sessionBack) return;
    consumeTerminalRefocusPending(tabId);
    if (isVisible && slotRef.current && isFocusUnclaimed(slotRef.current)) {
      focusTerminal(tabId);
    }
  }, [showDisconnectOverlay, sessionBack, isVisible, tabId, focusTerminal]);

  // The "Taken over" overlay closed because this tab reclaimed the session
  // (#4514): Reclaim held focus and has just left the DOM, so return focus to
  // the terminal when it is unclaimed — the same hand-back as #4513.
  const prevIsEvictedRef = useRef(isEvicted);
  useEffect(() => {
    const wasEvicted = prevIsEvictedRef.current;
    prevIsEvictedRef.current = isEvicted;
    if (!wasEvicted || isEvicted || showDisconnectOverlay) return;
    if (isVisible && slotRef.current && isFocusUnclaimed(slotRef.current)) {
      focusTerminal(tabId);
    }
  }, [isEvicted, showDisconnectOverlay, isVisible, tabId, focusTerminal]);

  return (
    <div
      ref={slotRef}
      className={`terminal-container ${isVisible ? "" : "terminal-container--hidden"}`}
      style={tabColor ? { border: `2px solid ${tabColor}` } : undefined}
    >
      {isDesktopEvicted && (
        <TerminalEvictedOverlay
          tabId={tabId}
          isActive={isVisible}
          // The repaint replays the prompt line: erase it too, or it shows twice.
          onBeforeReclaim={() => clearTerminal(tabId, { includeCursorLine: true })}
        />
      )}
      {!isDesktopEvicted && windowEviction && windowEvictedSessionId && (
        // No pre-reclaim clear: the terminal replays the session's scrollback
        // itself once this window controls the session again (it missed the
        // output emitted to the other window meanwhile).
        <TerminalWindowEvictedOverlay
          tabId={tabId}
          sessionId={windowEvictedSessionId}
          controllingWindowName={windowEviction.name}
          isActive={isVisible}
        />
      )}
      {setupNotice && (
        <AgentSetupTabStrip
          tabId={tabId}
          notice={setupNotice}
          exited={isExited}
          isActive={isVisible}
        />
      )}
      {showDisconnectOverlay && <TerminalDisconnectOverlay tabId={tabId} isActive={isVisible} />}
      {/* #9114: a focused broadcast target says typing here is not broadcast.
          Same top-notice slot, only while no session strip shows. */}
      {!isEvicted && !isExited && !showDisconnectOverlay && setupNotice === null && (
        <BroadcastTargetNotice tabId={tabId} />
      )}
      {/* #6757: a live local shell that started in home — its directory is missing.
          It shares the top-notice inset, so only while no other top strip shows. */}
      {!isEvicted && !isExited && !showDisconnectOverlay && setupNotice === null && (
        <DirectoryFallbackStrip tabId={tabId} />
      )}
      {/* #6966: an SSH session with agent forwarding on, but no local agent runs.
          Same top-notice slot; a local shell and an SSH tab never share one. */}
      {!isEvicted && !isExited && !showDisconnectOverlay && setupNotice === null && (
        <AgentForwardingStrip tabId={tabId} />
      )}
      {/* #7497: ModemManager may take a serial port's first bytes after it
          (re)opens. Same top-notice slot; only serial tabs ask. */}
      {!isEvicted && !isExited && !showDisconnectOverlay && setupNotice === null && (
        <SerialAdvisoryStrip tabId={tabId} />
      )}
      {/* #8752: a telnet auto-login was rejected or timed out. Same top-notice
          slot; only a telnet session with auto-login reports one. */}
      {!isEvicted && !isExited && !showDisconnectOverlay && setupNotice === null && (
        <AutoLoginFailureStrip tabId={tabId} />
      )}
      {/* #4078: the host refused the shell but SFTP works — no terminal to show. */}
      {!isEvicted && <TerminalFilesOnlyPanel tabId={tabId} isActive={isVisible} />}
      {isImportedConnectionHeld && <ImportedConnectionPrompt tabId={tabId} isVisible />}
      {!isEvicted && !isImportedConnectionHeld && <ImportedCommandBanner tabId={tabId} />}
      {/* #8498: the corner chips share one placement and never overlap — the
          bell (#9458) above the text size level (#6754) above the mouse-mode
          chip (#8831) above the latest-output pill (#6752). */}
      <TerminalCornerStack>
        <TerminalBellChip tabId={tabId} />
        <TerminalTextSizeIndicator tabId={tabId} />
        {/* #8831: a program turned mouse reporting on — how to select anyway. */}
        <TerminalMouseModeHint tabId={tabId} />
        {!overlayOwnsFocus && <LatestOutputPill tabId={tabId} />}
      </TerminalCornerStack>
      {/* #5509: the shell never announced its prompt — offer Send now. */}
      {!isEvicted && <InitialCommandHeldNotice tabId={tabId} />}
      {/* #8497: the first keyboard focus names the key that leaves the terminal. */}
      <TerminalLeaveHint tabId={tabId} />
      {/* Enter in the dead terminal runs the banner's action directly (#7439). */}
      {isExited && isViewMode && (
        <TerminalViewModeBanner
          tabId={tabId}
          notice={sessionEndNoticeForTab(tabId, lifecycle.exitInfo, lifecycle.endCause)}
        />
      )}
    </div>
  );
}

/** Stable, so the overlay does not see a new modifier list every render. */
const DRAG_CHIP_MODIFIERS = [keepDragChipInWindow];

function TabDragOverlay({ tab }: { tab: TerminalTab }) {
  return (
    <div className="tab tab--drag-overlay">
      <TabKindGlyph tab={tab} size={ICON_SIZE.sm} className="tab__icon" />
      <span className="tab__title">
        <span className="tab__title-head">{tab.title}</span>
      </span>
    </div>
  );
}
