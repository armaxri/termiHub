/**
 * Window event the terminal view listens for to open the broadcast scope
 * dialog (#8734): the broadcast toggle asks for the scope instead of widening
 * a remembered custom selection to all terminals.
 */
export const OPEN_BROADCAST_SCOPE_EVENT = "termihub:open-broadcast-scope";

/** Detail of {@link OPEN_BROADCAST_SCOPE_EVENT}. */
export interface OpenBroadcastScopeDetail {
  /** The terminal tab whose input is broadcast. */
  sourceTabId: string;
}

/** Open the broadcast scope dialog for input typed into `sourceTabId`. */
export function requestBroadcastScope(sourceTabId: string): void {
  const detail: OpenBroadcastScopeDetail = { sourceTabId };
  window.dispatchEvent(new CustomEvent(OPEN_BROADCAST_SCOPE_EVENT, { detail }));
}
