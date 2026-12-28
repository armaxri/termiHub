import { useCallback, useEffect, useRef, useState } from "react";
import {
  clearEmbeddedServerActivity,
  getEmbeddedServerActivity,
} from "@/services/embeddedServerApi";
import type { AccessLogEntry, DetailedServerStats, ServerActivity } from "@/types/embeddedServer";
import { errorMessage } from "@/utils/errorMessage";
import { clock } from "@/utils/clock";

/** How often the access log is polled while the server is running. */
const ACTIVITY_POLL_INTERVAL_MS = 1500;

/** Client-side view of a server's access log, accumulated across polls. */
export interface ActivityView {
  /** Buffered entries, oldest first, bounded by the server's log capacity. */
  entries: AccessLogEntry[];
  /** Cursor for the next incremental read. */
  cursor: number;
  /** Epoch of the buffered entries (a change means the log was cleared). */
  epoch: number;
  dropped: number;
  stats: DetailedServerStats | null;
}

/** The empty view before the first read. */
export const EMPTY_ACTIVITY: ActivityView = {
  entries: [],
  cursor: 0,
  epoch: 0,
  dropped: 0,
  stats: null,
};

/**
 * Fold an incremental backend read into the buffered view.
 *
 * New entries are appended and the buffer is capped at the log's capacity
 * (dropping the oldest). When the log was cleared (epoch changed) or the
 * backend's sequence went backwards (a re-created server), the buffer is
 * replaced instead of appended to.
 */
export function mergeActivity(prev: ActivityView, next: ServerActivity): ActivityView {
  const reset = next.epoch !== prev.epoch || next.latestSeq < prev.cursor;
  const base = reset ? [] : prev.entries;
  // Two reads under way at once have the same cursor.
  const fresh = reset ? next.entries : next.entries.filter((e) => e.seq > prev.cursor);
  const merged = [...base, ...fresh];
  const capped = merged.length > next.capacity ? merged.slice(-next.capacity) : merged;
  return {
    entries: capped,
    cursor: next.latestSeq,
    epoch: next.epoch,
    dropped: next.dropped,
    stats: next.stats,
  };
}

/** Result of {@link useEmbeddedServerActivity}. */
export interface EmbeddedServerActivityState {
  view: ActivityView;
  /**
   * False when the backend has no log for the server (never started, or hosted
   * on an agent that predates the access-log RPC).
   */
  available: boolean;
  /** Last read error, if any. */
  error: string | null;
  /**
   * Clear the server's log (and the local buffer). With `upToSeq`, only the
   * requests up to that `seq`: ones logged since then stay (#9830).
   */
  clear: (upToSeq?: number) => Promise<void>;
  /** Read it again now. */
  retry: () => Promise<void>;
}

/**
 * Keep an incrementally-polled copy of one server's access log and detailed
 * stats. Reads once on mount and then every
 * {@link ACTIVITY_POLL_INTERVAL_MS} while `live` (the server is running).
 */
export function useEmbeddedServerActivity(
  serverId: string,
  live: boolean
): EmbeddedServerActivityState {
  const [view, setView] = useState<ActivityView>(EMPTY_ACTIVITY);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const viewRef = useRef<ActivityView>(EMPTY_ACTIVITY);

  const refresh = useCallback(async () => {
    try {
      const since = viewRef.current.cursor;
      let next = await getEmbeddedServerActivity(serverId, since);
      // The log was cleared since the last read: an incremental read misses the
      // requests the clear kept (#9830), so read the whole log again.
      if (next !== null && since > 0 && next.epoch !== viewRef.current.epoch) {
        next = await getEmbeddedServerActivity(serverId, 0);
      }
      if (next === null) {
        setAvailable(false);
        return;
      }
      const merged = mergeActivity(viewRef.current, next);
      viewRef.current = merged;
      setAvailable(true);
      setError(null);
      setView(merged);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void refresh();
    if (!live) return;
    const interval = clock.setInterval(() => void refresh(), ACTIVITY_POLL_INTERVAL_MS);
    return () => clock.clearInterval(interval);
  }, [live, refresh]);

  const clear = useCallback(
    async (upToSeq?: number) => {
      await clearEmbeddedServerActivity(serverId, upToSeq);
      const prev = viewRef.current;
      // The requests logged after `upToSeq` stay (#9830); the read below sees
      // the new epoch and reads the whole log again.
      const kept = upToSeq === undefined ? [] : prev.entries.filter((e) => e.seq > upToSeq);
      viewRef.current = { ...prev, entries: kept, dropped: 0 };
      setView(viewRef.current);
      await refresh();
    },
    [serverId, refresh]
  );

  return { view, available, error, clear, retry: refresh };
}
