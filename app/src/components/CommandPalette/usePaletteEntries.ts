import { useEffect, useMemo, useState } from "react";
import { getActiveTab, getComposedLayout, useAppStore } from "@/store/appStore";
import { openTabPlacesIn } from "@/store/openTabPlaces";
import { otherWindowTabPlaces } from "@/store/otherWindowTabs";
import { collectWindowLayouts } from "@/services/api";
import { useMoveToWindowPicker } from "@/hooks/useMoveToWindowPicker";
import { collectWindowTabs } from "@/store/layoutHelpers";
import type { MoveWindowTarget, WindowInfo } from "@/types/window";
import type { WindowLayoutReport } from "@/types/generated/WindowLayoutReport";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { useActivePanelId, useLayoutRenderTree, useLayoutTabGroups } from "@/store/layoutSelectors";
import type { TabGroup } from "@/types/terminal";
import { moveActiveTabToTabGroup, tabGroupMoveTargets } from "@/utils/tabGroupMove";
import { canMoveActiveTabToWindow, moveActiveTabToWindow } from "@/services/contextCommands";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedBroadcast } from "@/store/useProjectedBroadcast";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useServiceEntries } from "@/components/ServicesSidebar/useServiceEntries";
import { useBulkEditRequest } from "@/components/Sidebar/bulkEditRequest";
import { useExperimentalFeatures, useLocalProcessSwitches } from "@/hooks/useExperimentalFeatures";
import { fileCapableConnections } from "@/utils/connectionFileActions";
import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { Automation } from "@/types/generated/Automation";
import type { SavedConnection } from "@/types/connection";
import type { WorkspaceSummary } from "@/types/workspace";
import type { ServiceEntry } from "@/utils/serviceRows";
import type { LocalProcessSwitches } from "@/utils/localProcessGate";
import type { AgentFavoriteCandidate } from "@/utils/connectionFavorites";
import type { PaletteEntry, PaletteMode } from "./paletteEntry";
import {
  newServiceEntries,
  serviceActionEntries,
  serviceEntries,
  type PaletteServiceStep,
  type ServiceActionsOf,
} from "./paletteServiceEntries";
import { usePaletteServiceStep } from "./usePaletteServiceStep";
import {
  agentConnectionEntries,
  agentFromSshEntries,
  remoteAgentEntries,
} from "./paletteAgentEntries";
import { useAgentSources } from "./useAgentSources";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { useDesktopVersion } from "@/hooks/useDesktopVersion";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentSetupPhase } from "@/store/agentSetupStatus";
import { commandEntries } from "./paletteCommandEntries";
import { shellChoiceEntries } from "./paletteShellEntries";
import { refreshLocalShellSources, useLocalShellSources } from "@/store/localShellChoices";
import { currentSettingsView } from "@/store/settingsBridge";
import {
  buildLocalShellChoices,
  type LocalShellChoice,
  type LocalShellChoices,
} from "@/utils/localShellChoices";
import { useCommandStateLabels } from "@/hooks/useCommandStateLabels";
import {
  automationEntries,
  broadcastEntries,
  connectionEntries,
  settingEntries,
  workspaceEntries,
} from "./paletteRootEntries";
import {
  broadcastPickEntries,
  browseFilesEntries,
  favoritePickEntries,
  moveAllTabsEntries,
  moveTabEntries,
  moveTabToGroupEntries,
  tabEntries,
} from "./palettePickerEntries";

/** What the palette lists and where an automation would run. */
interface PaletteEntries {
  /** All entries of the mode, by kind; the empty list regroups them (emptyQuerySections). */
  entries: PaletteEntry[];
  /** Where an automation would type: the active terminal tab's title, or null. */
  runTarget: string | null;
}

/** What the palette's entries are made from. */
interface PaletteSources {
  connections: readonly SavedConnection[];
  automations: readonly Automation[];
  agentCandidates: readonly AgentFavoriteCandidate[];
  /** The remote agents, while experimental features are on (#8516). */
  remoteAgents: readonly RemoteAgentDefinition[];
  setupPhases: Readonly<Record<string, AgentSetupPhase>>;
  desktopVersion: string | null | undefined;
  browsableConnections: readonly SavedConnection[];
  tabPlaces: readonly OpenTabPlace[];
  activeTabGroupId: string;
  /** The window's tab groups, for "Move tab to tab group…" (#9418). */
  tabGroups: readonly TabGroup[];
  /** What each toggle command does now (#8734). */
  stateLabels: Readonly<Record<string, string>>;
  bulkSelection: readonly string[];
  openBulkEdit: (ids: readonly string[]) => void;
  /** Each service as the sidebar lists it, with its search words and parent. */
  services: readonly ServiceEntry[];
  takeServiceStep: PaletteServiceStep;
  /** The service "Service actions" lists the other actions of (#10108). */
  serviceActionsOf: ServiceActionsOf | null;
  broadcasting: boolean;
  getBroadcastTargetTabIds: () => readonly string[];
  localSwitches: LocalProcessSwitches;
  workspaces: readonly WorkspaceSummary[];
  experimental: boolean;
  /** The open windows, for "Move tab to window…" and "Move all tabs to window…" (#8698). */
  windows: readonly WindowInfo[];
  windowLabel: string;
  /** The active tab can move to another window (#9476). */
  canMoveTab: boolean;
  moveTab: (target: MoveWindowTarget) => void;
  /** This window holds a tab to move. */
  canMoveAllTabs: boolean;
  moveAllTabs: (target: MoveWindowTarget) => void;
  /** The local shells "New terminal: <shell>" opens (#8845). */
  shellChoices: LocalShellChoices;
  openShell: (choice: LocalShellChoice) => void;
}

/** The entries of `mode`, from what the app holds now. */
function buildPaletteEntries(mode: PaletteMode, src: PaletteSources): PaletteEntry[] {
  const tabs = tabEntries(src.tabPlaces, src.connections);
  if (mode === "tabs") return tabs;
  if (mode === "broadcast") return broadcastPickEntries(src.automations);
  if (mode === "favorite") return favoritePickEntries(src.connections, src.agentCandidates);
  if (mode === "browse-files") return browseFilesEntries(src.browsableConnections);
  if (mode === "new-service") return newServiceEntries();
  if (mode === "service-actions") {
    return serviceActionEntries(src.services, src.takeServiceStep, src.serviceActionsOf);
  }
  if (mode === "move-tab-to-group") {
    return moveTabToGroupEntries(
      tabGroupMoveTargets(src.tabGroups, src.activeTabGroupId),
      (target) => void moveActiveTabToTabGroup(target)
    );
  }
  if (mode === "move-tab") {
    return moveTabEntries(src.windows, src.windowLabel, src.moveTab);
  }
  if (mode === "agent-from-ssh") return agentFromSshEntries(src.connections);
  if (mode === "move-all-tabs") {
    return moveAllTabsEntries(src.windows, src.windowLabel, src.moveAllTabs);
  }
  const commands = commandEntries({
    stateLabels: src.stateLabels,
    canBrowseFiles: src.browsableConnections.length > 0,
    canToggleFavorite: src.connections.length > 0 || src.agentCandidates.length > 0,
    canMoveTab: src.canMoveTab,
    canMoveAllTabs: src.canMoveAllTabs,
    bulkSelection: src.bulkSelection,
    openBulkEdit: src.openBulkEdit,
  });
  // "Stop all services" comes after each service's entries and the ways to
  // make one (#8419), never among them; "New service…" leads them (#8535).
  const serviceCommands = commands.filter((e) => e.kind === "command" && e.service && !e.picker);
  return [
    ...commands.filter((e) => !serviceCommands.includes(e)),
    ...shellChoiceEntries(src.shellChoices, src.openShell),
    ...serviceEntries(src.services, src.takeServiceStep),
    ...serviceCommands,
    ...broadcastEntries(
      src.broadcasting,
      () => src.getBroadcastTargetTabIds().length,
      src.automations.length
    ),
    ...automationEntries(src.automations, src.localSwitches),
    ...workspaceEntries(src.workspaces),
    ...tabs,
    ...connectionEntries(src.connections, src.tabPlaces, src.activeTabGroupId),
    // The remote agents' connections, then the agents and their actions (#8516).
    ...agentConnectionEntries(src.agentCandidates, src.tabPlaces, src.activeTabGroupId),
    ...(src.experimental ? remoteAgentEntries(src) : []),
    ...settingEntries(src.experimental),
  ];
}

/** Where an automation would type: the active terminal tab's title. */
function useRunTarget(): string | null {
  return useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "terminal" ? tab.title || "Terminal" : null;
  });
}

/** The saved connections "Browse files on…" offers (#7099). */
function useBrowsableConnections(connections: SavedConnection[]): SavedConnection[] {
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  const fileBrowserEnabled = useProjectedSettings().fileBrowserEnabled;
  return useMemo(
    () => fileCapableConnections(connections, connectionTypes, fileBrowserEnabled),
    [connections, connectionTypes, fileBrowserEnabled]
  );
}

/**
 * Every window's reported layout slice (#8683), read each time the palette
 * opens. Empty outside Tauri or when the read fails: the palette then lists
 * this window's tabs only.
 */
function useWindowLayouts(open: boolean): readonly WindowLayoutReport[] {
  const [reports, setReports] = useState<readonly WindowLayoutReport[]>([]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    Promise.resolve()
      .then(() => collectWindowLayouts())
      .then((next) => {
        if (live) setReports(next ?? []);
      })
      .catch((err: unknown) =>
        frontendLog("command_palette", `other windows' tabs unavailable: ${errorMessage(err)}`)
      );
    return () => {
      live = false;
    };
  }, [open]);
  return reports;
}

/**
 * Every open tab and where it is (#7930), this window's first, then the other
 * windows' (#8683), and the active tab group.
 */
function useTabPlaces(
  open: boolean,
  connections: readonly SavedConnection[]
): { tabPlaces: OpenTabPlace[]; activeTabGroupId: string } {
  // The composed layout is a stable reference while the layout is unchanged.
  const layout = useAppStore((s) => getComposedLayout(s));
  const windowLabel = useAppStore((s) => s.windowLabel);
  const defaultShell = useAppStore((s) => s.defaultShell);
  const reports = useWindowLayouts(open);
  const tabPlaces = useMemo(
    () => [
      ...openTabPlacesIn(layout),
      ...otherWindowTabPlaces(reports, windowLabel, connections, defaultShell),
    ],
    [layout, reports, windowLabel, connections, defaultShell]
  );
  return { tabPlaces, activeTabGroupId: layout.activeTabGroupId };
}

/**
 * The services the palette starts and stops (#6028), as the sidebar lists them:
 * found by the same words, a hop under its parent (#8500).
 */
function useServices(): readonly ServiceEntry[] {
  return useServiceEntries(false).entries;
}

/**
 * The palette's entries for `mode`: a sub-picker's own, or the root list's
 * commands, services, automations, workspaces, open tabs, connections and
 * settings. Recomputed as the app changes under an open palette, and on
 * each open.
 */
export function usePaletteEntries(
  mode: PaletteMode,
  open: boolean,
  serviceActionsOf: ServiceActionsOf | null = null
): PaletteEntries {
  const { connections } = useProjectedConnections();
  const automations = useAppStore((s) => s.automations);
  const experimental = useExperimentalFeatures();
  const { remoteAgents, agentCandidates } = useAgentSources(experimental);
  const setupPhases = useAgentSetupStatus((s) => s.phases);
  const desktopVersion = useDesktopVersion();
  const localSwitches = useLocalProcessSwitches();
  const runTarget = useRunTarget();
  const workspaces = useAppStore((s) => s.workspaces);
  const getBroadcastTargetTabIds = useAppStore((s) => s.getBroadcastTargetTabIds);
  const services = useServices();
  const takeServiceStep = usePaletteServiceStep();
  // Subscribed so the broadcast entry appears/disappears as broadcasting toggles.
  const broadcast = useProjectedBroadcast();
  // Context-bound command availability depends on live panel/terminal state;
  // subscribe so the entry list (and its disabled affordances) recompute when
  // the focused panel, its tabs, or the active panel change.
  const rootPanel = useLayoutRenderTree();
  const activePanelId = useActivePanelId();
  const browsableConnections = useBrowsableConnections(connections);
  const { tabPlaces, activeTabGroupId } = useTabPlaces(open, connections);
  const tabGroups = useLayoutTabGroups();
  const bulkSelection = useBulkEditRequest((s) => s.selection);
  const openBulkEdit = useBulkEditRequest((s) => s.open);
  // The open windows for "Move all tabs to window…" (#8698), read as it opens.
  const { windows, refreshOnOpen: refreshWindows } = useMoveToWindowPicker();
  useEffect(() => refreshWindows(open), [open, refreshWindows]);
  const windowLabel = useAppStore((s) => s.windowLabel);
  const canMoveAllTabs = useAppStore((s) => collectWindowTabs(s).length > 0);
  const moveAllTabsToWindow = useAppStore((s) => s.moveAllTabsToWindow);

  // "New terminal: <shell>" (#8845): the shells are read again as it opens.
  const shells = useLocalShellSources((s) => s.shells);
  const wsl = useLocalShellSources((s) => s.wsl);
  const platformDefault = useAppStore((s) => s.defaultShell);
  const addLocalShellTab = useAppStore((s) => s.addLocalShellTab);
  useEffect(() => {
    if (open) refreshLocalShellSources();
  }, [open]);

  // What each toggle does now, not what it can do (#8734).
  const stateLabels = useCommandStateLabels();
  const entries = useMemo<PaletteEntry[]>(
    () =>
      buildPaletteEntries(mode, {
        connections,
        automations,
        agentCandidates,
        remoteAgents,
        setupPhases,
        desktopVersion,
        browsableConnections,
        tabPlaces,
        activeTabGroupId,
        tabGroups,
        stateLabels,
        bulkSelection,
        openBulkEdit,
        services,
        takeServiceStep,
        serviceActionsOf,
        broadcasting: broadcast.active,
        getBroadcastTargetTabIds,
        localSwitches,
        workspaces,
        experimental,
        windows,
        windowLabel,
        // Read live: rootPanel / activePanelId below recompute it (#9476).
        canMoveTab: canMoveActiveTabToWindow(),
        moveTab: moveActiveTabToWindow,
        canMoveAllTabs,
        moveAllTabs: (target) => void moveAllTabsToWindow(target),
        shellChoices: buildLocalShellChoices({
          shells: shells ?? [],
          wsl,
          settings: currentSettingsView(),
          platformDefault,
        }),
        openShell: (choice) => addLocalShellTab({ shell: choice.shell }),
      }),
    // buildCommands() reads live panel/terminal state via the store to compute
    // each context command's availability; rootPanel and activePanelId are listed
    // so the entries (and their disabled affordances) recompute when focus moves,
    // even though they are not referenced directly in this closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      mode,
      open,
      broadcast,
      getBroadcastTargetTabIds,
      connections,
      agentCandidates,
      remoteAgents,
      setupPhases,
      desktopVersion,
      automations,
      experimental,
      workspaces,
      browsableConnections,
      rootPanel,
      activePanelId,
      stateLabels,
      services,
      takeServiceStep,
      serviceActionsOf,
      bulkSelection,
      openBulkEdit,
      tabPlaces,
      activeTabGroupId,
      tabGroups,
      windows,
      windowLabel,
      canMoveAllTabs,
      moveAllTabsToWindow,
      shells,
      wsl,
      platformDefault,
      addLocalShellTab,
    ]
  );
  return { entries, runTarget };
}
