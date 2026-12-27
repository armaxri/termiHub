import { useCallback, useSyncExternalStore } from "react";
import { useLocalFileSystem } from "./useLocalFileSystem";
import { useSessionFileSystem } from "./useSessionFileSystem";
import { useProjectedFileBrowsers } from "@/store/useProjectedFileBrowsers";
import type { FileBrowserPaneView } from "@/store/fileBrowsersBridge";
import type { PasteOptions } from "@/utils/fileDragMove";
import { useAppStore } from "@/store/appStore";
import { isRootDir, parentDir } from "@/utils/paths";
import { navHistoryTarget, pushNavHistory, stepNavHistory } from "@/utils/fileBrowserNav";
import {
  readSidebarNavHistory,
  subscribeSidebarNavHistory,
  writeSidebarNavHistory,
} from "./sidebarNavHistory";

/**
 * The per-pane UI-state fields a browser renders, sourced from the projected
 * `file-browser@<clientId>` region (#2228 render cut): the pane's listing, cwd,
 * and list-operation loading/error. The active/connected status and the file
 * *actions* still come from the per-mode hook — only these render reads are cut.
 */
function paneRenderState(pane: FileBrowserPaneView) {
  return {
    fileEntries: pane.entries,
    currentPath: pane.path,
    isLoading: pane.loading,
    error: pane.error,
  };
}

/** Back/Forward of the sidebar browser (#7101), as {@link useFileBrowser} returns it. */
export interface FileBrowserHistory {
  /** The folder Back opens, or `null`. */
  backTarget: string | null;
  /** The folder Forward opens, or `null`. */
  forwardTarget: string | null;
  goBack: () => void;
  goForward: () => void;
  /**
   * Remember the current folder before a move whose target is not known here
   * ("Go to the terminal's folder"), so Back returns to it.
   */
  rememberCurrentFolder: () => void;
}

/**
 * The browser's Back/Forward history, per browsed session (#7101). User moves
 * go through the returned `navigateTo` / `navigateUp`, which record the folder
 * left behind; the browser following the terminal's folder (OSC 7) navigates
 * the store directly and so records nothing.
 */
function useSidebarHistory(
  key: string | null,
  currentPath: string,
  baseNavigateTo: (path: string) => void,
  baseNavigateUp: () => void
) {
  const history = useSyncExternalStore(subscribeSidebarNavHistory, () =>
    readSidebarNavHistory(key)
  );
  const record = useCallback(
    (to: string | null) => {
      if (key)
        writeSidebarNavHistory(key, pushNavHistory(readSidebarNavHistory(key), currentPath, to));
    },
    [key, currentPath]
  );
  const navigateTo = useCallback(
    (path: string) => {
      record(path);
      baseNavigateTo(path);
    },
    [record, baseNavigateTo]
  );
  const navigateUp = useCallback(() => {
    if (currentPath && !isRootDir(currentPath)) record(parentDir(currentPath));
    baseNavigateUp();
  }, [currentPath, record, baseNavigateUp]);
  const step = useCallback(
    (direction: "back" | "forward") => {
      if (!key) return;
      const next = stepNavHistory(readSidebarNavHistory(key), currentPath, direction);
      if (!next) return;
      writeSidebarNavHistory(key, next.history);
      baseNavigateTo(next.target);
    },
    [key, currentPath, baseNavigateTo]
  );
  const goBack = useCallback(() => step("back"), [step]);
  const goForward = useCallback(() => step("forward"), [step]);
  const rememberCurrentFolder = useCallback(() => record(null), [record]);
  const nav: FileBrowserHistory = {
    backTarget: navHistoryTarget(history, currentPath, "back"),
    forwardTarget: navHistoryTarget(history, currentPath, "forward"),
    goBack,
    goForward,
    rememberCurrentFolder,
  };
  return { navigateTo, navigateUp, history: nav };
}

/**
 * Unified file browser hook that delegates to local or session mode.
 * All hooks are always called to satisfy Rules of Hooks.
 *
 * The active pane and each pane's per-render UI state (listing, cwd, loading,
 * error) are sourced from the authoritative client-scoped `file-browser` region via
 * {@link useProjectedFileBrowsers} (#2228); there is no `appStore` fallback. The
 * file *actions* still come from the per-mode hooks, which keep reading
 * `appStore` directly. Since the SFTP
 * convergence (#2313 / #2422) SSH browses through the session mode like every other
 * remote type — the legacy standalone SFTP browser is gone.
 *
 * Each browsed session (local, or one remote session) keeps its own
 * Back/Forward history (#7101), returned as `history`.
 */
export function useFileBrowser() {
  const projected = useProjectedFileBrowsers();
  const local = useLocalFileSystem();
  const session = useSessionFileSystem();
  const sessionFileBrowserId = useAppStore((s) => s.sessionFileBrowserId);

  const active = projected.mode === "local" ? local : projected.mode === "session" ? session : null;
  const pane =
    projected.mode === "local"
      ? projected.local
      : projected.mode === "session"
        ? projected.session
        : null;
  const historyKey =
    projected.mode === "local"
      ? "local"
      : projected.mode === "session" && sessionFileBrowserId
        ? `session:${sessionFileBrowserId}`
        : null;
  const nav = useSidebarHistory(
    historyKey,
    pane?.path ?? "",
    active?.navigateTo ?? noop,
    active?.navigateUp ?? noop
  );

  if (projected.mode === "local") {
    return {
      ...local,
      ...paneRenderState(projected.local),
      // This computer is no session: VS Code opens its files directly.
      sftpCapable: false,
      navigateTo: nav.navigateTo,
      navigateUp: nav.navigateUp,
      history: nav.history,
      mode: "local" as const,
    };
  }

  if (projected.mode === "session") {
    return {
      ...session,
      ...paneRenderState(projected.session),
      navigateTo: nav.navigateTo,
      navigateUp: nav.navigateUp,
      history: nav.history,
      mode: "session" as const,
    };
  }

  // "none" mode — return disconnected defaults
  return {
    fileEntries: [],
    currentPath: "/",
    isConnected: false,
    isLoading: false,
    error: null,
    navigateTo: async () => {},
    navigateUp: async () => {},
    refresh: async () => {},
    dismissError: () => {},
    downloadEntryTo: async () => {},
    uploadFile: async () => {},
    uploadFileFromPath: async () => {},
    createDirectory: async () => {},
    createFile: async () => {},
    deleteEntry: async () => {},
    renameEntry: async () => {},
    setPermissions: async () => {},
    setOwner: async () => {},
    createSymlink: async () => {},
    supportsPermissions: false,
    supportsOwner: false,
    supportsSymlink: false,
    supportsDragOut: false,
    transferQueueCapable: false,
    sftpCapable: false,
    openInVscode: async () => {},
    copyEntry: () => {},
    cutEntry: () => {},
    pasteEntry: async (_options?: PasteOptions) => {},
    history: nav.history,
    mode: "none" as const,
  };
}

function noop(): void {}
