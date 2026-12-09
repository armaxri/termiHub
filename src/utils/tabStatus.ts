import type { GraphicalSessionState } from "@/types/remoteDesktop";
import { graphicalConnectionState } from "@/utils/connectionStateCopy";

/**
 * Per-tab connection status derived from the real terminal-lifecycle maps.
 *
 * All of these maps are keyed by `tab.id`, so the derived status stays correct
 * for every tab — including background/inactive ones — without needing the tab
 * to be focused.
 */
export type TabStatus =
  | "connecting"
  | "starting"
  | "connected"
  | "failed"
  | "disconnected"
  | "exited"
  | "evicted"
  /**
   * An ended agent setup tab (#5980): its agent was installed (`finished`),
   * the host is still being checked, or the outcome is unknown (#5992). Not
   * derived here: the tab strip sets them from the setup's outcome.
   */
  | "finished"
  | "checking"
  | "unknown";

/**
 * The subset of the app store's tab-lifecycle maps needed to derive a tab's
 * connection status. Each is a `Record<tabId, …>`; presence of a key is what
 * matters (error maps also carry a message, but the status only needs the key).
 */
export interface TabStatusMaps {
  /** True while a createTerminal call is in-flight. */
  terminalConnecting: Record<string, boolean>;
  /** True while the agent is actively trying to reconnect. */
  terminalReconnectingTabs: Record<string, boolean>;
  /** Spawn error message for a tab whose terminal failed to start. */
  terminalSpawnErrors: Record<string, string>;
  /** Error message from a failed reconnect (agent auto-reconnect exhausted). */
  terminalDisconnectErrors: Record<string, string>;
  /** True when a tab's terminal session has exited. */
  terminalExitedTabs: Record<string, boolean>;
  /**
   * True when a tab is in the terminal `sessionLost` state (#2512): the transport
   * came back but the live agent session could not be recovered. Sourced from the
   * projected `session-lifecycle` region (it has no `appStore` twin), so it is
   * optional — absent on the pre-cut path and for consumers that do not read the
   * region. Without it a lost session falls through to `connected` and shows a
   * stale-green dot (#2524).
   */
  terminalSessionLost?: Record<string, boolean>;
  /**
   * True when another desktop/window took the tab's session over (SM-003,
   * single-attach). Region-only, so optional like `terminalSessionLost`.
   */
  terminalEvicted?: Record<string, boolean>;
  /**
   * True while a tab with shell integration on has not yet received its
   * shell's first OSC 133 command mark (#5891): the shell is still starting or
   * waits for input (a startup question) before its first prompt. Optional:
   * consumers that only ask "is this session live?" (broadcast, macros) omit it,
   * so a starting shell still receives input.
   */
  terminalAwaitingFirstPrompt?: Record<string, boolean>;
  /**
   * True when a tab's session ended because its process exited (#5955), not
   * because a link dropped or the user disconnected it: the tab shows a neutral
   * "exited" marker instead of the network-drop plug. Optional: only the tab
   * strip tells the two apart.
   */
  terminalProcessExited?: Record<string, boolean>;
}

/**
 * Derive the connection-status dot for a single tab from the tab-id-keyed
 * lifecycle maps.
 *
 * Priority order (most severe / most terminal first):
 *  0. `evicted`      — another desktop/window controls the session (SM-003); it
 *     is alive but not ours, so it must never read as `connected` (and input,
 *     e.g. broadcast, must skip it).
 *  1. `disconnected` (session lost) — the live session is unrecoverable (#2512);
 *     this is terminal, so it wins over a lingering in-flight connect flag.
 *  2. `connecting`   — a connect or reconnect attempt is in flight.
 *  3. `failed`       — a spawn or reconnect attempt errored out.
 *  4. `exited`       — the session's process exited on its own (#5955).
 *     `disconnected` — the session ended otherwise, without a recorded error.
 *  5. `starting`     — live, but shell integration is on and the shell has not
 *     reached its first prompt yet (#5891); a neutral dot, not green.
 *  6. `connected`    — no lifecycle flags set (the live, healthy state).
 *
 * @param maps  The tab-lifecycle maps (typically a slice of the app store).
 * @param tabId The tab whose status to derive.
 */
export function deriveTabStatus(maps: TabStatusMaps, tabId: string): TabStatus {
  if (maps.terminalEvicted?.[tabId]) {
    return "evicted";
  }
  // Session-lost is a terminal outcome: the transport recovered but the live
  // session is gone (#2512). It takes precedence over the in-flight/error flags
  // so the dot never lingers green (or pulses "connecting") after the loss (#2524).
  if (maps.terminalSessionLost?.[tabId]) {
    return "disconnected";
  }
  if (maps.terminalConnecting[tabId] || maps.terminalReconnectingTabs[tabId]) {
    return "connecting";
  }
  if (maps.terminalSpawnErrors[tabId] || maps.terminalDisconnectErrors[tabId]) {
    return "failed";
  }
  if (maps.terminalExitedTabs[tabId]) {
    return maps.terminalProcessExited?.[tabId] ? "exited" : "disconnected";
  }
  if (maps.terminalAwaitingFirstPrompt?.[tabId]) {
    return "starting";
  }
  return "connected";
}

/**
 * The tab mark of a remote-desktop (RDP / VNC) tab (#7112), with the marks a
 * terminal tab uses: a reconnecting desktop spins like a reconnecting
 * terminal, and every ended session shows the unplugged mark. `undefined`
 * (the tab's pane has not reported a state yet) draws none.
 */
export function remoteDesktopTabStatus(
  state: GraphicalSessionState | undefined
): TabStatus | undefined {
  if (!state) return undefined;
  const shared = graphicalConnectionState(state);
  switch (shared) {
    case "connecting":
    case "reconnecting":
      return "connecting";
    case "connected":
      return "connected";
    case "failed":
      return "failed";
    case "ended":
      return "disconnected";
  }
}
