import { create } from "zustand";
import { onAutoLoginFailure, type AutoLoginFailureEvent } from "@/services/events";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { forgetWithSession } from "./departedState";
import type { AutoLoginFailure } from "@/types/generated/AutoLoginFailure";

/** One session's failed auto-login, and whether its strip was dismissed. */
interface SessionAutoLoginFailure {
  failure: AutoLoginFailure;
  dismissed: boolean;
}

interface AutoLoginFailureStore {
  /** Failed auto-logins by session id. */
  bySession: Record<string, SessionAutoLoginFailure>;
}

/**
 * Telnet sessions whose auto-login was rejected or timed out (#8752), fed by
 * the backend's `auto-login-failure` events. Runtime-only and outside the app
 * store: a display feed for the tab's strip. A reconnect is a new session, so
 * a new failure shows again. A session's entry is dropped once no tab shows
 * the session any more (#7329).
 */
const useAutoLoginFailureStore = create<AutoLoginFailureStore>(() => ({
  bySession: {},
}));

/** Fold one `auto-login-failure` event into the per-session map. */
export function recordAutoLoginFailure(event: AutoLoginFailureEvent): void {
  useAutoLoginFailureStore.setState((s) => ({
    bySession: {
      ...s.bySession,
      [event.sessionId]: { failure: event.failure, dismissed: false },
    },
  }));
}

/** Hide `sessionId`'s strip for the rest of the session. */
export function dismissAutoLoginFailure(sessionId: string): void {
  useAutoLoginFailureStore.setState((s) => {
    const entry = s.bySession[sessionId];
    return entry && !entry.dismissed
      ? { bySession: { ...s.bySession, [sessionId]: { ...entry, dismissed: true } } }
      : s;
  });
}

/** `sessionId`'s failed auto-login while its strip should show, else `null`. */
export function useAutoLoginFailure(sessionId: string | null | undefined): AutoLoginFailure | null {
  return useAutoLoginFailureStore((s) => {
    const entry = sessionId ? s.bySession[sessionId] : undefined;
    return entry && !entry.dismissed ? entry.failure : null;
  });
}

/** Forget `sessionId`'s entry: no tab shows the session any more (#7329). */
function forgetAutoLoginFailure(sessionId: string): void {
  useAutoLoginFailureStore.setState((s) => {
    if (!(sessionId in s.bySession)) return s;
    const { [sessionId]: _dropped, ...rest } = s.bySession;
    return { bySession: rest };
  });
}

forgetWithSession(forgetAutoLoginFailure);

let subscribed: Promise<void> | null = null;

/** Subscribe to `auto-login-failure` once for the app's lifetime (idempotent). */
export function ensureAutoLoginFailureSubscribed(): Promise<void> {
  if (!subscribed) {
    const failed = (err: unknown) => {
      subscribed = null;
      frontendLog("auto_login_failure", `subscribe failed: ${errorMessage(err)}`);
    };
    try {
      subscribed = onAutoLoginFailure(recordAutoLoginFailure).then(() => undefined, failed);
    } catch (err) {
      // A non-Tauri environment can throw synchronously; never propagate.
      failed(err);
      return Promise.resolve();
    }
  }
  return subscribed;
}

/** How many sessions are tracked (tests). */
export function trackedAutoLoginFailures(): number {
  return Object.keys(useAutoLoginFailureStore.getState().bySession).length;
}

/** Forget every entry; for tests. */
export function resetAutoLoginFailures(): void {
  useAutoLoginFailureStore.setState({ bySession: {} });
}
