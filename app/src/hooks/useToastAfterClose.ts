import { useCallback, useEffect, useRef } from "react";

/** Run every held callback once, in the order they were held. */
function flush(pending: { current: (() => void)[] }): void {
  const raise = pending.current;
  pending.current = [];
  for (const fn of raise) fn();
}

/**
 * Hold a dialog's result toast until the dialog has closed (#6708, #6718).
 *
 * While a dialog is open, a success/info toast goes to that dialog's inline
 * status line (#5830). A dialog that raises its result and then closes itself
 * would take the message down with it, so the user never sees it. Pass the
 * raising call to the returned function instead:
 *
 * ```ts
 * const afterClose = useToastAfterClose(open);
 * afterClose(() => toast.success("Done"));
 * onOpenChange(false);
 * ```
 *
 * The held calls run:
 * - when `open` turns `false`. Effect cleanups run before effect bodies, so
 *   the Modal has unregistered its status line by then and the message lands
 *   in the toast stack;
 * - on unmount (a parent that drops the dialog instead of closing it), one
 *   microtask later, once the whole subtree, the Modal included, has unmounted;
 * - right away when the dialog is already closed (a result that arrives after
 *   the user dismissed the dialog).
 *
 * @param open - whether the dialog is open right now.
 * @returns a function that holds a toast-raising callback until the close.
 */
export function useToastAfterClose(open: boolean): (raise: () => void) => void {
  const pending = useRef<(() => void)[]>([]);
  const isOpen = useRef(open);

  useEffect(() => {
    if (!open && isOpen.current) flush(pending);
    isOpen.current = open;
  }, [open]);

  useEffect(
    () => () => {
      // Parent effects clean up before their children's when a subtree
      // unmounts, so wait until the Modal's status line is gone too.
      queueMicrotask(() => flush(pending));
    },
    []
  );

  return useCallback((raise: () => void) => {
    if (isOpen.current) pending.current.push(raise);
    else raise();
  }, []);
}
