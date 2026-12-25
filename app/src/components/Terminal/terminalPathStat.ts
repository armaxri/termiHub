/**
 * Existence checks for terminal path links (#8834, #8872): lazy, cached and
 * throttled. A local or WSL tab's path is checked with a local stat; an SSH
 * or agent tab's path with a stat through that session's own file access.
 */

import { localStat, sessionStat } from "@/services/api";
import type { EditorSessionRef } from "@/types/terminal";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { clock } from "@/utils/clock";

/** What a stat said about a path. */
type PathKind = "file" | "dir" | "missing";

interface CacheEntry {
  kind: PathKind;
  at: number;
}

/** How long a stat result is trusted. */
const PATH_CACHE_TTL_MS = 10_000;
/** How many paths the cache keeps. */
const PATH_CACHE_MAX = 512;
/** How many stats run at once; the rest wait their turn. */
const MAX_CONCURRENT_STATS = 4;

const statCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<PathKind>>();
const waiting: (() => void)[] = [];
let running = 0;

function runThrottled<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      task()
        .then(resolve, reject)
        .finally(() => {
          running--;
          waiting.shift()?.();
        });
    };
    if (running < MAX_CONCURRENT_STATS) start();
    else waiting.push(start);
  });
}

/** Forget every cached stat (tests). */
export function clearPathStatCache(): void {
  statCache.clear();
  inFlight.clear();
}

/** The cache key of `path`: a remote path is only the same path in the same session. */
function cacheKey(path: string, session: EditorSessionRef | undefined): string {
  return session ? `${session.sessionId}\n${path}` : path;
}

/**
 * Whether `path` is a file, a folder or missing: on this machine, or on the
 * remote host of `session` when it is given. Results are cached for
 * {@link PATH_CACHE_TTL_MS}, a check already running is shared, and at most
 * {@link MAX_CONCURRENT_STATS} run at once.
 */
export function statPathKind(path: string, session?: EditorSessionRef): Promise<PathKind> {
  const key = cacheKey(path, session);
  const now = clock.now();
  const cached = statCache.get(key);
  if (cached && now - cached.at < PATH_CACHE_TTL_MS) return Promise.resolve(cached.kind);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const stat = session ? () => sessionStat(session.sessionId, path) : () => localStat(path);
  const check = runThrottled(stat)
    .then((entry): PathKind => (entry.isDirectory ? "dir" : "file"))
    .catch((err: unknown): PathKind => {
      // A path that does not exist is the common case: no link, no noise.
      frontendLog("terminal_path_links", `nothing at ${path}: ${errorMessage(err)}`);
      return "missing";
    })
    .then((kind) => {
      statCache.delete(key);
      statCache.set(key, { kind, at: clock.now() });
      if (statCache.size > PATH_CACHE_MAX) {
        const oldest = statCache.keys().next().value;
        if (oldest !== undefined) statCache.delete(oldest);
      }
      inFlight.delete(key);
      return kind;
    });
  inFlight.set(key, check);
  return check;
}
