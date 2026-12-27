import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fileUndoPlace, type FileUndoPlace } from "@/utils/fileMoveUndo";
import { getHomeDir } from "@/services/api";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";
import { listingFailureMessage } from "@/utils/fileOpError";
import { isRootDir, parentDir } from "@/utils/paths";
import {
  EMPTY_NAV_HISTORY,
  navHistoryTarget,
  pushNavHistory,
  stepNavHistory,
  type NavHistory,
} from "@/utils/fileBrowserNav";
import { paneFileOps, type PaneFileOps } from "./paneFileOps";

/** One pane's directory listing and navigation. */
export interface PaneListing {
  /** The directory shown (empty until the first listing resolved). */
  path: string;
  /** Its entries, as listed; the pane sorts and filters them for display. */
  entries: FileEntry[];
  loading: boolean;
  /** The last listing error, cleared by the next successful listing. */
  error: string | null;
  /**
   * List `path` and show it, remembering the folder left behind for Back
   * (#7101). Resolves once the listing settled.
   */
  navigate: (path: string) => Promise<void>;
  /** Re-list the current directory. */
  refresh: () => Promise<void>;
  /**
   * List again the folder whose listing failed (#8389): the error block's
   * Retry. Without a failure it re-lists the current directory.
   */
  retry: () => Promise<void>;
  /** Clear the listing error; the last folder that listed shows again (#8389). */
  dismissError: () => void;
  /** Go to the parent directory (no-op at a root); Back returns. */
  up: () => Promise<void>;
  /** The folder Back opens, or `null` (#7101). */
  backTarget: string | null;
  /** The folder Forward opens, or `null` (#7101). */
  forwardTarget: string | null;
  /** Open the previous folder (no-op without one). */
  back: () => Promise<void>;
  /** Open the folder Back left (no-op without one). */
  forward: () => Promise<void>;
  /** File operations on this pane's side (row menu, folder drops, #6643). */
  ops: PaneFileOps;
  /** Where this pane's renames run, for their Undo (#9600); `null` without a session. */
  undoPlace?: FileUndoPlace | null;
  /** The remote pane's session (#9610), for its capabilities and its terminal; `null` locally. */
  sessionId?: string | null;
}

/** True for `/`, a Windows drive root and a UNC share root (#6396). */
export const isRootPath = isRootDir;

/**
 * Resolve a symbolic start directory (`~`) to the real one, using the listing:
 * every entry's parent is the listed directory.
 */
function resolveListedPath(requested: string, entries: FileEntry[]): string {
  if (requested !== "~" || entries.length === 0) return requested;
  return parentDir(entries[0].path);
}

/**
 * The listing of one transfer-view pane (#3558). The local pane
 * lists the local disk; the remote pane lists `sessionId` through the session
 * file browser and resets when the session changes. A slower, older listing
 * never overwrites a newer one. The pane keeps a Back/Forward history of the
 * folders it showed, in memory, reset with the session (#7101).
 */
export function usePaneListing(
  side: PaneSide,
  sessionId: string | null,
  initialPath?: string
): PaneListing {
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const pathRef = useRef("");
  // The directory last asked for, and its listing while in flight. Until a
  // listing resolves, `path` is empty: a refresh then joins the pending listing
  // (or, after it failed, re-requests its directory) instead of listing "" —
  // which superseded the first listing and stranded the pane (#4910).
  const requestedRef = useRef("");
  const inFlight = useRef<Promise<void> | null>(null);

  const ops = useMemo(() => paneFileOps(side, sessionId), [side, sessionId]);
  const undoPlace = useMemo(
    () => fileUndoPlace(side === "local" ? "local" : "session", sessionId),
    [side, sessionId]
  );

  const [history, setHistory] = useState<NavHistory>(EMPTY_NAV_HISTORY);
  const historyRef = useRef<NavHistory>(EMPTY_NAV_HISTORY);
  const updateHistory = useCallback((next: NavHistory) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  // Lists a folder without touching the history: the first listing, Refresh,
  // and Back/Forward themselves.
  const list = useCallback(
    (target: string): Promise<void> => {
      if ((side === "remote" && !sessionId) || !target) return Promise.resolve();
      requestedRef.current = target;
      const seq = ++requestSeq.current;
      const isLatest = () => seq === requestSeq.current;
      setLoading(true);
      const listing = (async () => {
        try {
          const listed = await ops.list(target);
          if (!isLatest()) return;
          const resolved = resolveListedPath(target, listed);
          pathRef.current = resolved;
          setPath(resolved);
          setEntries(listed);
          setError(null);
        } catch (err) {
          if (isLatest()) setError(listingFailureMessage(err, target));
        } finally {
          if (isLatest()) {
            setLoading(false);
            inFlight.current = null;
          }
        }
      })();
      inFlight.current = listing;
      return listing;
    },
    [side, sessionId, ops]
  );

  const navigate = useCallback(
    (target: string): Promise<void> => {
      if ((side === "remote" && !sessionId) || !target) return Promise.resolve();
      updateHistory(pushNavHistory(historyRef.current, pathRef.current, target));
      return list(target);
    },
    [side, sessionId, list, updateHistory]
  );

  const refresh = useCallback((): Promise<void> => {
    if (!pathRef.current && inFlight.current) return inFlight.current;
    return list(pathRef.current || requestedRef.current);
  }, [list]);

  const retry = useCallback((): Promise<void> => {
    if (!error) return refresh();
    return list(requestedRef.current || pathRef.current);
  }, [error, list, refresh]);

  const dismissError = useCallback(() => setError(null), []);

  const up = useCallback(async () => {
    const current = pathRef.current;
    if (!current || isRootPath(current)) return;
    await navigate(parentDir(current));
  }, [navigate]);

  const step = useCallback(
    async (direction: "back" | "forward") => {
      const next = stepNavHistory(historyRef.current, pathRef.current, direction);
      if (!next) return;
      updateHistory(next.history);
      await list(next.target);
    },
    [list, updateHistory]
  );
  const back = useCallback(() => step("back"), [step]);
  const forward = useCallback(() => step("forward"), [step]);

  // Initial listing, and a fresh start whenever the remote session changes.
  useEffect(() => {
    pathRef.current = "";
    requestedRef.current = "";
    inFlight.current = null;
    updateHistory(EMPTY_NAV_HISTORY);
    setPath("");
    setEntries([]);
    setError(null);
    if (side === "remote") {
      if (sessionId) void list(initialPath ?? "~");
      return;
    }
    if (initialPath) {
      void list(initialPath);
      return;
    }
    getHomeDir()
      .then((home) => list(home))
      .catch(() => list("/"));
    // `initialPath` only seeds the first listing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side, sessionId, list]);

  return {
    path,
    entries,
    loading,
    error,
    navigate,
    refresh,
    retry,
    dismissError,
    up,
    backTarget: navHistoryTarget(history, path, "back"),
    forwardTarget: navHistoryTarget(history, path, "forward"),
    back,
    forward,
    ops,
    undoPlace,
    sessionId: side === "remote" ? sessionId : null,
  };
}
