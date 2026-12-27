import { useEffect, useSyncExternalStore } from "react";

/**
 * Whether Settings ▸ Updates is on screen (#8575). The page shows the same
 * actions as the update popup, so the popup stays away while it is: at
 * 800x600 it would sit on top of the page's own buttons.
 *
 * It tracks one container, the Settings tab: Updates has no other home
 * (#9373). A count, not a flag, so a remount that mounts the new page before
 * the old one unmounts never reads as "off screen".
 */
let onScreen = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Mark the Updates page as on screen while `active` holds. */
export function useMarkUpdatePageOnScreen(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    onScreen += 1;
    emit();
    return () => {
      onScreen -= 1;
      emit();
    };
  }, [active]);
}

/** Whether Settings ▸ Updates is on screen. */
export function useUpdatePageOnScreen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => onScreen > 0,
    () => false
  );
}
