import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * A callback whose identity never changes but that always calls the latest
 * `fn` (#6585). For event handlers handed to memoised rows: a handler that
 * closes over fast-changing state (the selection, the visible rows) would
 * otherwise give every row a new prop, and so a re-render, whenever that
 * state changes. Not for functions called during render.
 */
export function useStableCallback<A extends unknown[], R>(
  fn: (...args: A) => R
): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}
