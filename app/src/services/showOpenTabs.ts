/**
 * "Show tabs" (#9152): what the active workspace's row does instead of
 * launching it again. The open tabs already are that workspace, so launching
 * would only end every session to reopen the same tabs. This brings the
 * window that holds them to the front and asks for focus on the terminal
 * area's entry point, the same one F6 lands on.
 *
 * Store-free on purpose: the layout-persistence slice calls it, so the focus
 * request is the app-wide terminal-area event (answered by `focusRecovery`),
 * not a call into the store.
 */
import { currentWindowLabel } from "@/store/windowHelpers";
import { focusWindowWithToast } from "@/utils/focusWindowWithToast";
import { FOCUS_TERMINAL_AREA_EVENT } from "@/services/noticeFocus";

/** Bring this window to the front and focus its open tabs. */
export async function showOpenTabs(): Promise<void> {
  await focusWindowWithToast(currentWindowLabel());
  window.dispatchEvent(new CustomEvent(FOCUS_TERMINAL_AREA_EVENT));
}
