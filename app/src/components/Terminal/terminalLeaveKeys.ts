import { create } from "zustand";
import { getActionAccelerator, onOverridesReplaced } from "@/services/keybindings";
import { INPUT_MODALITY_ATTR } from "@/services/inputModality";
import { tf } from "@/i18n/catalog";

/**
 * The way out of a focused terminal, made known (#8497, WCAG 2.1.2).
 *
 * A focused terminal keeps Tab, Escape, the arrows and bare F6 for its
 * program, so the only keyboard way out is the "also from terminal" region
 * keys (Cmd+F6 on macOS, Ctrl+F6 elsewhere; #4773). Two things say so:
 *
 * - **Always**: the terminal's input is described by a hidden sentence naming
 *   those keys ("Press Ctrl+F6 to move to the next area, Ctrl+Shift+F6 to go
 *   back."), so a screen reader says it every time the terminal takes focus.
 * - **Once per session**: the first time a terminal takes focus from the
 *   keyboard, a small chip ("Ctrl+F6 leaves the terminal") shows in its corner
 *   until the terminal loses focus or a few seconds pass. It never comes back
 *   in this session, so it does not nag.
 *
 * Both read the effective binding, so a rebound key is the one named.
 */

/** The next / previous region actions that also work inside a terminal. */
export const LEAVE_NEXT_ACTION = "focus-next-region-anywhere";
export const LEAVE_PREV_ACTION = "focus-prev-region-anywhere";

/** How long (ms) the first-focus chip stays up while the terminal keeps focus. */
export const TERMINAL_LEAVE_HINT_MS = 8000;

/** The effective keys that leave a focused terminal; `null` when unbound. */
export interface TerminalLeaveKeys {
  next: string | null;
  prev: string | null;
}

/** The keys that leave a focused terminal now, after any rebinding. */
export function terminalLeaveKeys(): TerminalLeaveKeys {
  return {
    next: getActionAccelerator(LEAVE_NEXT_ACTION),
    prev: getActionAccelerator(LEAVE_PREV_ACTION),
  };
}

/**
 * The terminal input's accessible description, or `null` when both keys are
 * unbound (then nothing true can be said).
 */
export function terminalLeaveDescription(
  keys: TerminalLeaveKeys = terminalLeaveKeys()
): string | null {
  const { next, prev } = keys;
  if (next && prev) return tf("terminal.leaveKeys.description", { next, prev });
  if (next) return tf("terminal.leaveKeys.descriptionNext", { next });
  if (prev) return tf("terminal.leaveKeys.descriptionPrev", { prev });
  return null;
}

/** The first-focus chip's text, or `null` when both keys are unbound. */
export function terminalLeaveHintText(
  keys: TerminalLeaveKeys = terminalLeaveKeys()
): string | null {
  const key = keys.next ?? keys.prev;
  return key ? tf("terminal.leaveKeys.hint", { key }) : null;
}

/** The DOM id of a terminal's hidden leave-keys description. */
export function terminalLeaveDescriptionId(tabId: string): string {
  return `terminal-leave-keys-${tabId}`;
}

interface TerminalLeaveHintStore {
  /** The tab whose chip is up, with its text; `null` while none shows. */
  shown: TerminalLeaveHintShown | null;
}

/** The chip that shows: its tab, its text, and the key the text names. */
export interface TerminalLeaveHintShown {
  tabId: string;
  /** The whole line, e.g. "Ctrl+F6 leaves the terminal". */
  text: string;
  /** The key inside {@link text}, drawn as a key cap (#9413). */
  key: string;
}

const useTerminalLeaveHintStore = create<TerminalLeaveHintStore>(() => ({ shown: null }));

/**
 * Whether the chip was shown in this window's session already. Module scope,
 * so a remount or another terminal never shows it a second time.
 */
let offeredThisSession = false;

/** Show the chip on `tabId`, unless it was shown this session already. */
export function offerTerminalLeaveHint(tabId: string): void {
  if (offeredThisSession) return;
  const keys = terminalLeaveKeys();
  const key = keys.next ?? keys.prev;
  const text = terminalLeaveHintText(keys);
  if (!key || !text) return;
  offeredThisSession = true;
  useTerminalLeaveHintStore.setState({ shown: { tabId, text, key } });
}

/** Take the chip down; with `tabId`, only when it shows on that tab. */
export function hideTerminalLeaveHint(tabId?: string): void {
  const { shown } = useTerminalLeaveHintStore.getState();
  if (!shown || (tabId !== undefined && shown.tabId !== tabId)) return;
  useTerminalLeaveHintStore.setState({ shown: null });
}

/** The chip that shows now, with its tab, or `null`. */
export function currentTerminalLeaveHint(): TerminalLeaveHintShown | null {
  return useTerminalLeaveHintStore.getState().shown;
}

/** The chip while it shows on `tabId`, else `null`. */
export function useTerminalLeaveHint(tabId: string): TerminalLeaveHintShown | null {
  return useTerminalLeaveHintStore((s) => (s.shown?.tabId === tabId ? s.shown : null));
}

/** Test-only: forget that the chip was shown, and take it down. */
export function __resetTerminalLeaveHintForTest(): void {
  offeredThisSession = false;
  useTerminalLeaveHintStore.setState({ shown: null });
}

/** What {@link wireTerminalLeaveHint} needs of an xterm instance. */
export interface LeaveHintTerminal {
  readonly element: HTMLElement | undefined;
  readonly textarea: HTMLTextAreaElement | undefined;
}

/**
 * Describe `xterm`'s input with the leave keys and offer the first-focus chip
 * when it takes focus from the keyboard. The description is refreshed on every
 * focus and when the overrides are reset, so it names a rebound key (a
 * rebinding happens in Settings, so the terminal is focused again after it).
 * Returns the teardown.
 */
export function wireTerminalLeaveHint(xterm: LeaveHintTerminal, tabId: string): () => void {
  const input = xterm.textarea ?? xterm.element?.querySelector("textarea") ?? null;
  const host = xterm.element;
  if (!input || !host) return () => {};

  const description = document.createElement("span");
  description.id = terminalLeaveDescriptionId(tabId);
  description.className = "sr-only";
  description.setAttribute("data-testid", `terminal-leave-keys-${tabId}`);
  host.appendChild(description);

  const refresh = () => {
    const text = terminalLeaveDescription();
    description.textContent = text ?? "";
    if (text) input.setAttribute("aria-describedby", description.id);
    else input.removeAttribute("aria-describedby");
  };
  refresh();

  const onFocus = () => {
    refresh();
    if (document.documentElement.getAttribute(INPUT_MODALITY_ATTR) === "keyboard") {
      offerTerminalLeaveHint(tabId);
    }
  };
  const onBlur = () => hideTerminalLeaveHint(tabId);
  input.addEventListener("focus", onFocus);
  input.addEventListener("blur", onBlur);
  const stopOverrides = onOverridesReplaced(refresh);

  return () => {
    input.removeEventListener("focus", onFocus);
    input.removeEventListener("blur", onBlur);
    stopOverrides();
    hideTerminalLeaveHint(tabId);
    description.remove();
    if (input.getAttribute("aria-describedby") === description.id) {
      input.removeAttribute("aria-describedby");
    }
  };
}
