import { useMemo } from "react";
import { getActiveTab, getComposedLayout, useAppStore } from "@/store/appStore";
import { openTabPlacesIn } from "@/store/openTabPlaces";
import { useActivePanelId, useLayoutRenderTree } from "@/store/layoutSelectors";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedBroadcast } from "@/store/useProjectedBroadcast";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useServiceEntries } from "@/components/ServicesSidebar/useServiceEntries";
import { useBulkEditRequest } from "@/components/Sidebar/bulkEditRequest";
import { useExperimentalFeatures, useLocalProcessSwitches } from "@/hooks/useExperimentalFeatures";
import { fileCapableConnections } from "@/utils/connectionFileActions";
import { agentFavoriteCandidates } from "@/utils/connectionFavorites";
import type { PaletteEntry, PaletteMode } from "./paletteEntry";
import { serviceEntries } from "./paletteServiceEntries";
import { commandEntries, recordLabelOf } from "./paletteCommandEntries";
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
  tabEntries,
} from "./palettePickerEntries";

/** What the palette lists and where an automation would run. */
interface PaletteEntries {
  /** All entries of the mode, by kind; the empty list regroups them (emptyQuerySections). */
  entries: PaletteEntry[];
  /** Where an automation would type: the active terminal tab's title, or null. */
  runTarget: string | null;
}

/** Where an automation would type: the active terminal tab's title. */
function useRunTarget(): string | null {
  return useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "terminal" ? tab.title || "Terminal" : null;
  });
}

/**
 * The palette's entries for `mode`: a sub-picker's own, or the root list's
 * commands, services, automations, workspaces, open tabs, connections and
 * settings. Recomputed as the app changes under an open palette, and on
 * each open.
 */
export function usePaletteEntries(mode: PaletteMode, open: boolean): PaletteEntries {
  const { connections } = useProjectedConnections();
  const automations = useAppStore((s) => s.automations);
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  const experimental = useExperimentalFeatures();
  // Connections saved on remote agents, for "Toggle favorite…" (#7237).
  const { remoteAgents, agentDefinitions } = useProjectedAgents();
  const agentCandidates = useMemo(
    () => (experimental ? agentFavoriteCandidates(remoteAgents, agentDefinitions) : []),
    [experimental, remoteAgents, agentDefinitions]
  );
  const localSwitches = useLocalProcessSwitches();
  const recording = useAppStore((s) => s.recording !== null);
  const runTarget = useRunTarget();
  const workspaces = useAppStore((s) => s.workspaces);
  const getBroadcastTargetTabIds = useAppStore((s) => s.getBroadcastTargetTabIds);
  const { entries: serviceList } = useServiceEntries(false);
  const serviceModels = useMemo(() => serviceList.map((entry) => entry.model), [serviceList]);
  // Subscribed so the broadcast entry appears/disappears as broadcasting toggles.
  const broadcast = useProjectedBroadcast();
  // Context-bound command availability depends on live panel/terminal state;
  // subscribe so the entry list (and its disabled affordances) recompute when
  // the focused panel, its tabs, or the active panel change.
  const rootPanel = useLayoutRenderTree();
  const activePanelId = useActivePanelId();
  const fileBrowserEnabled = useProjectedSettings().fileBrowserEnabled;
  const browsableConnections = useMemo(
    () => fileCapableConnections(connections, connectionTypes, fileBrowserEnabled),
    [connections, connectionTypes, fileBrowserEnabled]
  );
  // Every open tab and where it is (#7930); the composed layout is a stable
  // reference while the layout is unchanged.
  const layout = useAppStore((s) => getComposedLayout(s));
  const tabPlaces = useMemo(() => openTabPlacesIn(layout), [layout]);
  const bulkSelection = useBulkEditRequest((s) => s.selection);
  const openBulkEdit = useBulkEditRequest((s) => s.open);

  // What it does now, not what it can do.
  const recordLabel = recordLabelOf(recording, runTarget);
  const entries = useMemo<PaletteEntry[]>(() => {
    const tabs = tabEntries(tabPlaces, connections);
    if (mode === "tabs") return tabs;
    if (mode === "broadcast") return broadcastPickEntries(automations);
    if (mode === "favorite") return favoritePickEntries(connections, agentCandidates);
    if (mode === "browse-files") return browseFilesEntries(browsableConnections);
    const commands = commandEntries({
      recordLabel,
      canBrowseFiles: browsableConnections.length > 0,
      canToggleFavorite: connections.length > 0 || agentCandidates.length > 0,
      bulkSelection,
      openBulkEdit,
    });
    return [
      ...commands,
      ...serviceEntries(serviceModels),
      ...broadcastEntries(
        broadcast.active,
        () => getBroadcastTargetTabIds().length,
        automations.length
      ),
      ...automationEntries(automations, localSwitches),
      ...workspaceEntries(workspaces),
      ...tabs,
      ...connectionEntries(connections, tabPlaces, layout.activeTabGroupId),
      ...settingEntries(experimental),
    ];
    // buildCommands() reads live panel/terminal state via the store to compute
    // each context command's availability; rootPanel and activePanelId are listed
    // so the entries (and their disabled affordances) recompute when focus moves,
    // even though they are not referenced directly in this closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mode,
    open,
    broadcast,
    getBroadcastTargetTabIds,
    connections,
    agentCandidates,
    automations,
    experimental,
    workspaces,
    browsableConnections,
    rootPanel,
    activePanelId,
    recordLabel,
    serviceModels,
    bulkSelection,
    openBulkEdit,
    tabPlaces,
    layout.activeTabGroupId,
  ]);
  return { entries, runTarget };
}
