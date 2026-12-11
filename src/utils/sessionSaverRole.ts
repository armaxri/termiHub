/**
 * Which window saves the last session (#7303).
 *
 * Every native window has its own JS context and store, so exactly one of them
 * must write the last-session document; the others only report their layout
 * slice. That window used to be the one labelled `main`, for good: closing it
 * while another window stayed open, or a macOS Dock reopen (which creates a
 * `win-N` window), left nobody saving and restore returned stale state.
 *
 * The backend now elects the saver from the live windows. This module tracks
 * the answer for one window: it asks on demand ({@link SessionSaverRole.refresh},
 * called on boot and on every `windows-changed` nudge) and reports when the
 * window *takes the role over* from another one.
 */

/** Tracks whether this window holds the session-saver role. */
export interface SessionSaverRole {
  /** Whether this window saves the last session right now. */
  isSaver: () => boolean;
  /** Ask the backend again; resolves once the answer is applied. */
  refresh: () => Promise<void>;
}

export interface SessionSaverRoleOptions {
  /** Ask the backend whether this window is the saver. */
  resolve: () => Promise<boolean>;
  /**
   * The role to assume until the backend answers, and whenever it cannot be
   * asked (browser dev mode, an IPC error): the main window saves, others don't.
   */
  fallback: boolean;
  /**
   * Called when a later answer hands this window the role it did not hold. The
   * first answer never calls it — a window that boots as the saver has nothing
   * to take over.
   */
  onGained: () => void;
  /** Called with the reason when the backend could not be asked. */
  onError?: (err: unknown) => void;
}

export function createSessionSaverRole(options: SessionSaverRoleOptions): SessionSaverRole {
  let saver = options.fallback;
  let answered = false;
  // Only the newest question may set the role: answers can arrive out of order.
  let latest = 0;

  return {
    isSaver: () => saver,
    refresh: async () => {
      const request = ++latest;
      let next: unknown;
      try {
        next = await options.resolve();
      } catch (err) {
        options.onError?.(err);
        return;
      }
      // Anything but a yes or a no is no answer: keep the role as it is.
      if (request !== latest || typeof next !== "boolean") return;
      const gained = answered && !saver && next;
      saver = next;
      answered = true;
      if (gained) options.onGained();
    },
  };
}
