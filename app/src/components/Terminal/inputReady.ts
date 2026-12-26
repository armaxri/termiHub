/**
 * The one "is this terminal's input ready" rule (#9117).
 *
 * A terminal takes input when it has a live session and no other desktop or
 * window controls that session. While it does not (a reconnect is running, the
 * session ended or was lost, the session was taken over) keys and pastes are
 * not sent, and every surface says so the same way:
 *
 * - the terminal body hides its cursor, so the pane no longer reads as a live
 *   prompt ({@link applyInputCursor});
 * - a dropped key or paste pulses the pane notice that is already up and the
 *   screen reader hears what was not sent ({@link nudgeInputPaused});
 * - the terminal menu's Paste is off and says why ({@link inputPausedReasonText}).
 *
 * Every surface reads {@link inputPauseReason}; none decides for itself.
 */
import type { Terminal as XTerm } from "@xterm/xterm";
import { useAppStore } from "@/store/appStore";
import {
  currentSessionView,
  effectiveConnecting,
  effectiveReconnecting,
  isTabEvicted,
  onSessionView,
} from "@/store/sessionBridge";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { announce } from "@/services/announcer";
import { t, tf } from "@/i18n/catalog";
import { clock } from "@/utils/clock";
import { INPUT_DROPPED_EVENT } from "./inputDroppedEvent";

/** Why a terminal's input is paused, or `null` when it is ready. */
export type InputPauseReason = "reconnecting" | "ended" | "evicted";

// ── The terminal's own session ──────────────────────────────────────────────

/**
 * The session each mounted terminal sends its input to, `null` while it has
 * none (a reconnect is running, the session ended). Only `Terminal.tsx` writes
 * it: the tab's stored session id outlives a reconnect, this does not.
 */
const inputSessions = new Map<string, string | null>();
const sessionListeners = new Set<() => void>();

/** Record the session `tabId`'s terminal sends its input to (`null`: none). */
export function setTerminalInputSession(tabId: string, sessionId: string | null): void {
  if (inputSessions.has(tabId) && inputSessions.get(tabId) === sessionId) return;
  inputSessions.set(tabId, sessionId);
  sessionListeners.forEach((listener) => listener());
}

/** Forget `tabId`'s terminal (it unmounted). */
export function forgetTerminalInputSession(tabId: string): void {
  if (!inputSessions.delete(tabId)) return;
  sessionListeners.forEach((listener) => listener());
}

/** Subscribe to changes of any terminal's input session. */
export function onTerminalInputSessionChange(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

/**
 * The session `tabId`'s terminal sends to; `fallback` when no terminal has
 * reported one (a surface that knows the session another way).
 */
export function inputSessionOf(tabId: string, fallback: string | null = null): string | null {
  return inputSessions.has(tabId) ? (inputSessions.get(tabId) ?? null) : fallback;
}

// ── The rule ────────────────────────────────────────────────────────────────

/**
 * Why input to `tabId` (sending to `sessionId`) is paused, or `null` when it
 * is ready: it has a live session and nobody else controls it.
 */
export function inputPauseReason(tabId: string, sessionId: string | null): InputPauseReason | null {
  if (isTabEvicted(tabId)) return "evicted";
  if (sessionId && useAppStore.getState().isSessionWindowEvicted(sessionId)) return "evicted";
  const projected = currentSessionView()[tabId];
  // The terminal's own session is the authority: the region can lag behind it
  // (still "reconnecting" or "disconnected" after the terminal is wired to its
  // new session), and keys typed then are sent. Only a lost session, whose id
  // outlives it, takes no input while the terminal holds it.
  const lost = projected?.status === "sessionLost";
  if (sessionId && !lost) return null;
  // A running reconnect, or its loop between attempts (the backoff wait).
  const loopPhase = projected?.reconnect?.phase;
  const reconnecting =
    effectiveReconnecting(projected) ||
    effectiveConnecting(projected) ||
    loopPhase === "waiting" ||
    loopPhase === "connecting";
  return reconnecting && !lost ? "reconnecting" : "ended";
}

/** {@link inputPauseReason} for `tabId`'s mounted terminal. */
export function currentInputPauseReason(tabId: string): InputPauseReason | null {
  const stored = useAppStore.getState().tabContent[tabId]?.sessionId ?? null;
  return inputPauseReason(tabId, inputSessionOf(tabId, stored));
}

/**
 * Subscribe to everything the rule reads: the terminals' own sessions, the
 * session region and the app store (window ownership, stored session ids).
 */
export function onInputPauseSourcesChange(notify: () => void): () => void {
  const offs = [
    onTerminalInputSessionChange(notify),
    onSessionView(notify),
    useAppStore.subscribe(notify),
  ];
  return () => offs.forEach((off) => off());
}

/**
 * Call `onChange` with `tabId`'s pause reason now and whenever it changes.
 * Imperative, for a surface that is not React state (the terminal's cursor).
 */
export function watchInputPause(
  tabId: string,
  onChange: (reason: InputPauseReason | null) => void
): () => void {
  let last = currentInputPauseReason(tabId);
  onChange(last);
  return onInputPauseSourcesChange(() => {
    const next = currentInputPauseReason(tabId);
    if (next === last) return;
    last = next;
    onChange(next);
  });
}

/** Whether `tabId`'s terminal takes input now. */
export function isInputReady(tabId: string): boolean {
  return currentInputPauseReason(tabId) === null;
}

/** Why input is paused, as the menu's Paste says it ("The session is reconnecting"). */
export function inputPausedReasonText(reason: InputPauseReason): string {
  return t(`input.paused.${reason}`);
}

// ── The dropped-key nudge ───────────────────────────────────────────────────

/** How long one nudge waits before the next dropped key nudges again. */
export const INPUT_NUDGE_COOLDOWN_MS = 2000;

const lastNudgeAt = new Map<string, number>();

/** The tab's title, for the announcement. */
function tabTitleOf(tabId: string): string {
  return getAllTabsAcrossGroupTrees().find((tab) => tab.id === tabId)?.title ?? t("input.tab");
}

/**
 * A key or paste for `tabId` was not sent because input is paused: pulse the
 * pane notice in `target`'s slot and tell the screen reader. At most once per
 * {@link INPUT_NUDGE_COOLDOWN_MS}, so held-down typing does not flicker.
 */
export function nudgeInputPaused(
  tabId: string,
  reason: InputPauseReason,
  target: HTMLElement | null | undefined
): void {
  const now = clock.now();
  const last = lastNudgeAt.get(tabId);
  if (last !== undefined && now - last < INPUT_NUDGE_COOLDOWN_MS) return;
  lastNudgeAt.set(tabId, now);
  target?.dispatchEvent(new CustomEvent(INPUT_DROPPED_EVENT, { bubbles: true }));
  announce(tf(`input.notSent.${reason}`, { tab: tabTitleOf(tabId) }), "polite", {
    key: `input-not-sent:${tabId}`,
  });
}

/** Forget `tabId`'s nudge cooldown (its terminal unmounted; tests). */
export function forgetInputNudge(tabId: string): void {
  lastNudgeAt.delete(tabId);
}

// ── The cursor ──────────────────────────────────────────────────────────────

/** The cursor colour while input is paused: none, so no live prompt shows. */
export const PAUSED_CURSOR_COLOR = "#00000000";

/** The cursor options a terminal has while it takes input. */
export interface LiveCursorOptions {
  cursorStyle: "block" | "underline" | "bar";
  cursorBlink: boolean;
  theme: NonNullable<XTerm["options"]["theme"]>;
}

/**
 * Give `xterm` the live cursor (`paused` false) or the paused one: a thin,
 * still, transparent bar, so the pane no longer reads as a live prompt. A bar,
 * not a block: a transparent block would hide the character under it too.
 */
export function applyInputCursor(xterm: XTerm, paused: boolean, live: LiveCursorOptions): void {
  if (paused) {
    xterm.options.cursorBlink = false;
    xterm.options.cursorStyle = "bar";
    xterm.options.cursorInactiveStyle = "none";
    xterm.options.theme = { ...live.theme, cursor: PAUSED_CURSOR_COLOR };
  } else {
    xterm.options.cursorBlink = live.cursorBlink;
    xterm.options.cursorStyle = live.cursorStyle;
    xterm.options.cursorInactiveStyle = "outline";
    xterm.options.theme = live.theme;
  }
}
