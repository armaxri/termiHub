import { create } from "zustand";
import { tf } from "@/i18n/catalog";
import { getPlatform, type Platform } from "@/utils/platform";

/**
 * The "this program uses the mouse" chip (#8831).
 *
 * When the program in a terminal turns on mouse reporting (tmux with
 * `mouse on`, vim with `mouse=a`, htop), xterm hands it every click and drag,
 * so a plain drag no longer selects and a plain right-click no longer opens
 * termiHub's menu (#3801). The way back is a modifier: Shift+drag selects
 * (Alt+drag on macOS, where xterm only forces a selection with Option held
 * and `macOptionClickForcesSelection` on), and Shift+right-click opens the
 * terminal menu. Nobody is told that, so the first time a program in a tab
 * turns reporting on, a small chip in the terminal's corner stack says so.
 *
 * It shows once per tab: a remount, a reconnect or the program turning
 * reporting on again does not bring it back. It never takes focus or pointer
 * events, and goes away after {@link TERMINAL_MOUSE_MODE_HINT_MS}.
 */

/** How long (ms) the chip stays up. */
export const TERMINAL_MOUSE_MODE_HINT_MS = 8000;

/**
 * The DEC private modes that turn mouse reporting on: X10 (9), normal (1000),
 * button-event (1002) and any-event (1003) tracking. 1005/1006/1015 only pick
 * the encoding, so they do not count.
 */
export const MOUSE_REPORTING_MODES: ReadonlySet<number> = new Set([9, 1000, 1002, 1003]);

/** Whether a `CSI ? … h` (DECSET) parameter list turns mouse reporting on. */
export function enablesMouseReporting(params: readonly (number | number[])[]): boolean {
  return params.some((p) => typeof p === "number" && MOUSE_REPORTING_MODES.has(p));
}

/**
 * The chip's text for `platform`. Modifiers are named as the rest of the app
 * names them (`formatComboForDisplay`): "Alt" on every platform, which is also
 * what a German Mac keyboard prints on the Option key.
 */
export function terminalMouseModeHintText(platform: Platform = getPlatform()): string {
  return platform === "macos"
    ? tf("terminal.mouseMode.hint", { select: "Alt+drag" })
    : tf("terminal.mouseMode.hint", { select: "Shift+drag" });
}

interface TerminalMouseModeHintStore {
  /** The chip's text per tab, while it shows there. */
  shown: Record<string, string>;
}

const useTerminalMouseModeHintStore = create<TerminalMouseModeHintStore>(() => ({ shown: {} }));

/**
 * The tabs that were offered the chip already. Module scope, so a remount of
 * the same tab never shows it a second time.
 */
const offeredTabs = new Set<string>();

/** Show the chip on `tabId`, unless that tab was offered it already. */
export function offerTerminalMouseModeHint(
  tabId: string,
  platform: Platform = getPlatform()
): void {
  if (offeredTabs.has(tabId)) return;
  offeredTabs.add(tabId);
  const text = terminalMouseModeHintText(platform);
  useTerminalMouseModeHintStore.setState((s) => ({ shown: { ...s.shown, [tabId]: text } }));
}

/** Take the chip down on `tabId`. */
export function hideTerminalMouseModeHint(tabId: string): void {
  if (!(tabId in useTerminalMouseModeHintStore.getState().shown)) return;
  useTerminalMouseModeHintStore.setState((s) => {
    const shown = { ...s.shown };
    delete shown[tabId];
    return { shown };
  });
}

/** The chip's text while it shows on `tabId`, else `null`. */
export function useTerminalMouseModeHint(tabId: string): string | null {
  return useTerminalMouseModeHintStore((s) => s.shown[tabId] ?? null);
}

/** The chip's text on `tabId` now, else `null`. */
export function currentTerminalMouseModeHint(tabId: string): string | null {
  return useTerminalMouseModeHintStore.getState().shown[tabId] ?? null;
}

/** Test-only: forget every offered tab, and take all chips down. */
export function __resetTerminalMouseModeHintForTest(): void {
  offeredTabs.clear();
  useTerminalMouseModeHintStore.setState({ shown: {} });
}

/** What {@link wireTerminalMouseModeHint} needs of an xterm instance. */
export interface MouseModeHintTerminal {
  readonly parser: {
    registerCsiHandler(
      id: { prefix?: string; final: string },
      callback: (params: (number | number[])[]) => boolean
    ): { dispose(): void };
  };
}

/**
 * Offer the chip on `tabId` the first time the program in `xterm` turns mouse
 * reporting on. The handler only watches: it returns `false`, so xterm's own
 * DECSET handling still runs. Returns the teardown.
 */
export function wireTerminalMouseModeHint(
  xterm: MouseModeHintTerminal,
  tabId: string,
  platform: Platform = getPlatform()
): () => void {
  const disposable = xterm.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
    if (enablesMouseReporting(params)) offerTerminalMouseModeHint(tabId, platform);
    return false;
  });
  return () => {
    disposable.dispose();
    hideTerminalMouseModeHint(tabId);
  };
}
