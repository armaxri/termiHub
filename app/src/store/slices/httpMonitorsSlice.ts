import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import type { HttpMonitorState } from "@/types/network";
import {
  networkHttpMonitorDeleteFolder,
  networkHttpMonitorFolders,
  networkHttpMonitorList,
  networkHttpMonitorMoveToFolder,
  networkHttpMonitorReorder,
  networkHttpMonitorSaveFolders,
} from "@/services/networkApi";
import { newId } from "@/services/transport/ids";
import { reorderAndPersist } from "@/store/listReorder";
import { folderListActions, type FolderListActions } from "@/store/folderListActions";
import type { ListFolder } from "@/types/generated/ListFolder";

/**
 * HTTP monitors domain slice (extracted under #2077 via #2300): the list of
 * running network HTTP monitors that the Network Tools sidebar keeps in sync
 * as the single source of truth, plus its replace-all setter. Extracted
 * verbatim from the monolithic root store as a behavior-preserving Zustand
 * slice — the setter still receives the shared `set` typed against the full
 * {@link AppState}, so the public store shape and behavior are unchanged. The
 * tab-opening `openNetworkDiagnosticTab` action deliberately stays in the tab
 * domain. Mirrors the SSH tunnel slice (#2077) and the embedded-server /
 * macros / plugins / session-history / zoom / command-palette slices
 * (#2113/#2114/#2115/#2299/#2300).
 */

export interface HttpMonitorsSlice {
  /** Running network HTTP monitors (populated by NetworkToolsSidebar on open). */
  httpMonitors: HttpMonitorState[];
  /** Replace the full list of HTTP monitors. */
  setHttpMonitors: (monitors: HttpMonitorState[]) => void;
  /**
   * Move a monitor in the user's order (#7977), as every list with a user
   * order does (#7906): shown at once, then stored; put back on failure.
   */
  reorderHttpMonitors: (oldIndex: number, newIndex: number) => Promise<void>;
  /** The Monitors folders, in sibling order (#9935). */
  httpMonitorFolders: ListFolder[];
  /** Replace the Monitors folders with what the backend stores. */
  setHttpMonitorFolders: (folders: ListFolder[]) => void;
  /** The Monitors folder actions (#9935), the one folder tree's. */
  httpMonitorFolderActions: FolderListActions<ListFolder>;
}

/** A monitor as the folder actions see it: by id, name and folder. */
interface MonitorFolderItem {
  id: string;
  name: string;
  folderId?: string | null;
  monitor: HttpMonitorState;
}

/** A monitor as a folder item. */
const folderItemOf = (monitor: HttpMonitorState): MonitorFolderItem => ({
  id: monitor.config.id,
  name: monitor.config.name?.trim() || monitor.config.url,
  folderId: monitor.config.folderId ?? null,
  monitor,
});

/** The monitor of a folder item, in the folder the item is in now. */
const monitorOf = ({ monitor, folderId }: MonitorFolderItem): HttpMonitorState => {
  const { folderId: _was, ...config } = monitor.config;
  return { ...monitor, config: folderId ? { ...config, folderId } : config };
};

/** A monitor as the shared reorder sees it: by its config's id. */
interface MonitorItem {
  id: string;
  monitor: HttpMonitorState;
}

export const createHttpMonitorsSlice: StateCreator<AppState, [], [], HttpMonitorsSlice> = (
  set,
  get
) => ({
  httpMonitors: [],
  setHttpMonitors: (monitors) => set({ httpMonitors: monitors }),
  httpMonitorFolders: [],
  setHttpMonitorFolders: (folders) => set({ httpMonitorFolders: folders }),
  httpMonitorFolderActions: folderListActions<MonitorFolderItem, ListFolder>(
    {
      items: () => get().httpMonitors.map(folderItemOf),
      folders: () => get().httpMonitorFolders,
      setItems: (items) => set({ httpMonitors: items.map(monitorOf) }),
      setFolders: (httpMonitorFolders) => set({ httpMonitorFolders }),
      // What the backend stores, after a change it refused or a delete.
      restore: async () => {
        const [monitors, folders] = await Promise.all([
          networkHttpMonitorList(),
          networkHttpMonitorFolders(),
        ]);
        set({ httpMonitors: monitors, httpMonitorFolders: folders });
      },
      newFolderId: () => newId("monitor-folder"),
      makeFolder: (folder) => folder,
      things: "monitors",
      logName: "Monitor folder",
    },
    {
      // Called through, so a test's mock of the API module is read when used.
      saveFolders: (folders) => networkHttpMonitorSaveFolders(folders),
      deleteFolder: (id) => networkHttpMonitorDeleteFolder(id),
      moveToFolder: (ids, folderId) => networkHttpMonitorMoveToFolder(ids, folderId),
      reorder: (ids) => networkHttpMonitorReorder(ids),
    }
  ),
  reorderHttpMonitors: (oldIndex, newIndex) =>
    reorderAndPersist<MonitorItem>(
      {
        current: () => get().httpMonitors.map((monitor) => ({ id: monitor.config.id, monitor })),
        apply: (items) => set({ httpMonitors: items.map((item) => item.monitor) }),
        persist: networkHttpMonitorReorder,
        thing: "monitor",
      },
      { oldIndex, newIndex }
    ),
});
