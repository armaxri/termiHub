import { createContext, useContext, useEffect, useRef, useState } from "react";

/**
 * The run controls of the service rows a list shows, by row key (#9580).
 *
 * Space on a focused row runs its run control through the list's shared row
 * keys (`useFlatRovingNav`'s `onRun`, `ROW_RUN_KEY`), as in every other list.
 * What a service row's run control does (Start, Stop, Retry, Restart, or the
 * step that fixes why it failed, #8415) is known only to the row, which holds
 * its kind's handlers. So each row registers its current run here, and the
 * list's `onRun` / `canRun` look it up by the row's key.
 */
export interface ServiceRowRuns {
  /** Whether the row `key` has a run control now. */
  has: (key: string) => boolean;
  /** Run the run control of row `key`. Returns whether it had one. */
  run: (key: string) => boolean;
  /** Register `run` as row `key`'s run control; returns the unregister. */
  register: (key: string, run: () => void) => () => void;
}

/** A fresh, empty {@link ServiceRowRuns}. */
export function createServiceRowRuns(): ServiceRowRuns {
  const runs = new Map<string, () => void>();
  return {
    has: (key) => runs.has(key),
    run: (key) => {
      const run = runs.get(key);
      run?.();
      return run !== undefined;
    },
    register: (key, run) => {
      runs.set(key, run);
      return () => {
        if (runs.get(key) === run) runs.delete(key);
      };
    },
  };
}

/** The list's run controls; none outside a list that offers Space. */
export const ServiceRowRunsContext = createContext<ServiceRowRuns | null>(null);

/** The run controls of a list's service rows, stable for the list's life. */
export function useServiceRowRuns(): ServiceRowRuns {
  const [runs] = useState(createServiceRowRuns);
  return runs;
}

/**
 * Register a service row's run control `run` under `key` with its list, for
 * the list's Space. `undefined` while the row has none. The latest `run` is
 * called, so the caller need not memoize it.
 */
export function useServiceRowRun(key: string, run: (() => void) | undefined): void {
  const runs = useContext(ServiceRowRunsContext);
  const latest = useRef(run);
  latest.current = run;
  const has = run !== undefined;
  useEffect(() => {
    if (!runs || !has) return;
    return runs.register(key, () => latest.current?.());
  }, [runs, key, has]);
}
