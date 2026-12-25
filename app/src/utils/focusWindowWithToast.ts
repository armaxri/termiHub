/**
 * Bring another termiHub window to the front (#8682).
 *
 * The one "focus window" implementation: the tab menu's "Focus <window>", the
 * Open Connections window chip and the destination of a moved tab all call
 * it, so a failure always looks the same, with the shared failure toast and a
 * Retry.
 */
import { toast } from "@/components/ui";
import { focusWindow } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { windowDisplayName } from "@/utils/windowPicker";

/**
 * Focus the window labelled `label`. Resolves `true` when it was focused, and
 * `false` after a failure, which it reports with a toast.
 */
export async function focusWindowWithToast(label: string): Promise<boolean> {
  try {
    await focusWindow(label);
    return true;
  } catch (err) {
    frontendLog("multi_window", `focusing window ${label} failed: ${errorMessage(err)}`);
    // An app-given window title ("Window 2"), not a user's name: not quoted.
    const windowTitle = windowDisplayName(label);
    toast.failure({
      title: `Couldn't focus ${windowTitle}`,
      reason: err,
      retry: () => void focusWindowWithToast(label),
    });
    return false;
  }
}
