/**
 * The "Input wasn't sent" notice of a live session that did not take input.
 *
 * Two paths end here. A direct session answers the `send_input` call itself
 * with `timeout` (#7317, see `detachedSessionInput`). An agent-hosted session
 * cannot: its input is handed to the agent without waiting, and a refusal —
 * the session stopped taking input, or another desktop took it over — comes
 * back later as the backend's `terminal-input-refused` event (#7345).
 *
 * Either way the user sees one replaceable toast per session, with the reason
 * the backend or the agent gave.
 */

import { toast } from "@/components/ui";
import { t } from "@/i18n/catalog";
import {
  onTerminalInputRefused,
  terminalDispatcher,
  type TerminalInputRefusedEvent,
} from "@/services/events";
import { errorMessage } from "@/utils/errorMessage";
import { frontendError, frontendLog } from "@/utils/frontendLog";

/**
 * Tell the user that input to the live session `sessionId` was not sent.
 * One toast per session: a burst of keystrokes that all fail replaces it
 * instead of stacking.
 */
export function showInputNotSent(sessionId: string, reason: string): void {
  toast.failure({
    title: t("terminal.inputNotSent.title"),
    reason,
    id: `input-not-sent-${sessionId}`,
  });
}

/**
 * Show one `terminal-input-refused` event. The event reaches every window;
 * only the window that shows the session's terminal tells the user.
 */
export function handleTerminalInputRefused(event: TerminalInputRefusedEvent): void {
  if (!terminalDispatcher.showsSession(event.sessionId)) return;
  frontendError(
    "terminal",
    `input to session ${event.sessionId} was refused by its agent: ${event.reason}`
  );
  showInputNotSent(event.sessionId, event.reason);
}

let subscribed: Promise<void> | null = null;

/** Subscribe to `terminal-input-refused` once for the app's lifetime (idempotent). */
export function ensureInputRefusedSubscribed(): Promise<void> {
  if (!subscribed) {
    const failed = (err: unknown) => {
      subscribed = null;
      frontendLog("terminal", `terminal-input-refused subscribe failed: ${errorMessage(err)}`);
    };
    try {
      subscribed = onTerminalInputRefused(handleTerminalInputRefused).then(() => undefined, failed);
    } catch (err) {
      // A non-Tauri environment can throw synchronously; never propagate.
      failed(err);
      return Promise.resolve();
    }
  }
  return subscribed;
}

/** Test-only: forget the subscription so a test can subscribe afresh. */
export function resetInputRefusedSubscriptionForTest(): void {
  subscribed = null;
}
