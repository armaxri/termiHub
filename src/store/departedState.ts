/**
 * Forget state keyed by a session or tab id once the session or tab left the
 * window (#7329, audit 2026-12 REL-28).
 *
 * Several small modules keep a module-level map keyed by session id ("asked
 * the backend once per session", "when input was last sent") or by tab id
 * ("the last search query"). Session and tab ids are never reused, so an entry
 * that is only ever added stays for the life of the window: one more per
 * session, in a window that can stay open for weeks.
 *
 * Such a module registers a forget callback here ({@link forgetWithSession},
 * {@link forgetWithTab}). The store's startup subscriptions run one
 * {@link createDepartedWatcher} over the window's tabs; when a tab, or the
 * last tab that showed a session, is gone, the callbacks run for its id.
 *
 * A tab can drop out of the composed layout for a moment and come back (a
 * rejected layout intent rolls the view back before the tab content follows,
 * #3256/#3336). Forgetting at once would then re-ask the backend and re-show a
 * notice the user had dismissed, so an id is only forgotten once it has stayed
 * away for {@link FORGET_DELAY_MS}.
 *
 * This module imports nothing from the store, so any module may register
 * without creating an import cycle.
 */

import { clock, type TimerHandle } from "@/utils/clock";

/** How long a tab or session must stay away before its state is forgotten. */
export const FORGET_DELAY_MS = 5_000;

type Forget = (id: string) => void;

const sessionForgetters = new Set<Forget>();
const tabForgetters = new Set<Forget>();

/**
 * Call `forget` with a session id once no tab of this window shows that
 * session any more. Returns the unregister function.
 */
export function forgetWithSession(forget: Forget): () => void {
  sessionForgetters.add(forget);
  return () => {
    sessionForgetters.delete(forget);
  };
}

/**
 * Call `forget` with a tab id once that tab left this window (closed, or moved
 * to another window). Returns the unregister function.
 */
export function forgetWithTab(forget: Forget): () => void {
  tabForgetters.add(forget);
  return () => {
    tabForgetters.delete(forget);
  };
}

/** The tabs a window shows and the sessions those tabs show. */
export interface ShownIds {
  tabs: ReadonlySet<string>;
  sessions: ReadonlySet<string>;
}

/** The {@link ShownIds} of a window's tabs. */
export function shownIds(tabs: readonly { id: string; sessionId?: string | null }[]): ShownIds {
  const sessions = new Set<string>();
  for (const tab of tabs) if (tab.sessionId) sessions.add(tab.sessionId);
  return { tabs: new Set(tabs.map((tab) => tab.id)), sessions };
}

/** A running watcher: tell it the tabs may have changed, or stop it. */
export interface DepartedWatcher {
  /** The window's tabs may have changed: note what left. */
  changed: () => void;
  /** Stop, dropping what was still waiting to be forgotten. */
  dispose: () => void;
}

/**
 * Watch the ids `read` returns and run the registered forget callbacks for a
 * tab or session that left and stayed away for `delayMs`.
 */
export function createDepartedWatcher(
  read: () => ShownIds,
  delayMs: number = FORGET_DELAY_MS
): DepartedWatcher {
  let previous = read();
  const waitingTabs = new Set<string>();
  const waitingSessions = new Set<string>();
  let timer: TimerHandle | null = null;

  const sweep = (): void => {
    timer = null;
    const now = read();
    for (const id of waitingTabs) {
      if (!now.tabs.has(id)) for (const forget of tabForgetters) forget(id);
    }
    for (const id of waitingSessions) {
      if (!now.sessions.has(id)) for (const forget of sessionForgetters) forget(id);
    }
    waitingTabs.clear();
    waitingSessions.clear();
  };

  return {
    changed: () => {
      const next = read();
      const waiting = waitingTabs.size + waitingSessions.size;
      for (const id of previous.tabs) if (!next.tabs.has(id)) waitingTabs.add(id);
      for (const id of previous.sessions) if (!next.sessions.has(id)) waitingSessions.add(id);
      previous = next;
      // Each new departure restarts the wait, so the newest one also stays
      // away for the whole delay before the sweep.
      if (waitingTabs.size + waitingSessions.size > waiting) {
        if (timer !== null) clock.clearTimeout(timer);
        timer = clock.setTimeout(sweep, delayMs);
      }
    },
    dispose: () => {
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
      waitingTabs.clear();
      waitingSessions.clear();
    },
  };
}
