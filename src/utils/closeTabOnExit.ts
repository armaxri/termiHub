/**
 * Close a shell tab when its shell exits normally (#6751).
 *
 * Typing `exit` (or Ctrl+D) ends a shell on purpose; Windows Terminal, iTerm2,
 * Terminal.app and VS Code all close the tab then. The
 * `shellExitTabAction` setting chooses between that (`"close"`, the default)
 * and keeping the tab on its session-end strip (`"keep"`).
 *
 * Only a *clean* exit closes: exit code 0, not ended by the user, and no link
 * end cause. A non-zero exit, a dropped link, a crash or an unknown status
 * always keeps the tab and its strip, so failures stay visible. Only local
 * shells (including WSL) and Docker shells close: an SSH logout, a serial or
 * telnet session and an agent session keep their tab. The closed tab joins
 * the usual Reopen toast.
 */
import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { currentSettingsView } from "@/store/settingsBridge";
import { getAllLeaves } from "@/utils/panelTree";
import { reopenPayloadForTab, showReopenToast } from "@/utils/reopenTab";
import type { AppSettings } from "@/types/connection";
import type { ShellExitTabAction } from "@/types/generated/ShellExitTabAction";
import type { SessionEndCause } from "@/types/generated/SessionEndCause";
import type { TerminalExitReason } from "@/types/terminal";

export type { ShellExitTabAction };

/** The built-in default: close the tab on a clean exit. */
export const DEFAULT_SHELL_EXIT_TAB_ACTION: ShellExitTabAction = "close";

/** Every choice, in the order the Settings select lists them. */
export const SHELL_EXIT_TAB_ACTION_CHOICES: readonly ShellExitTabAction[] = ["close", "keep"];

/** Connection types whose clean exit closes the tab: shells the user ends with `exit`. */
const CLOSE_ON_EXIT_TYPES: ReadonlySet<string> = new Set(["local", "docker"]);

/** The stored choice, or the default when it is unset or not a known value. */
export function resolveShellExitTabAction(
  settings: Pick<AppSettings, "shellExitTabAction">
): ShellExitTabAction {
  const stored = settings.shellExitTabAction;
  return stored && SHELL_EXIT_TAB_ACTION_CHOICES.includes(stored)
    ? stored
    : DEFAULT_SHELL_EXIT_TAB_ACTION;
}

/** How a session ended, as the terminal's exit handler learns it. */
export interface ShellExitFacts {
  /** The tab's connection type (`config.type`). */
  connectionType: string;
  /** Whether the tab is attached to a persistent background session. */
  persistent: boolean;
  /** The process exit code, `null` when unknown. */
  exitCode: number | null;
  /** The classified exit reason (`clean` = code 0 and not ended by the user). */
  reason: TerminalExitReason;
  /** Why the link ended, when the backend knows; a shell exit carries none. */
  endCause: SessionEndCause | null | undefined;
}

/** Whether a session end is a shell the user ended normally, on a transport that closes. */
export function isCleanShellExit(facts: ShellExitFacts): boolean {
  return (
    facts.reason === "clean" &&
    facts.exitCode === 0 &&
    facts.endCause == null &&
    !facts.persistent &&
    CLOSE_ON_EXIT_TYPES.has(facts.connectionType)
  );
}

/** Whether the current settings close the tab after this session end. */
export function shouldCloseTabOnExit(
  settings: Pick<AppSettings, "shellExitTabAction">,
  facts: ShellExitFacts
): boolean {
  return resolveShellExitTabAction(settings) === "close" && isCleanShellExit(facts);
}

/**
 * Close `tabId` after its shell exited cleanly, when the setting says so,
 * offering Reopen. Returns whether the tab was closed. Call it after the exit
 * is recorded; a tab already gone (closed meanwhile) is left alone.
 */
export function closeTabAfterShellExit(tabId: string, facts: ShellExitFacts): boolean {
  if (!shouldCloseTabOnExit(currentSettingsView(), facts)) return false;
  for (const group of getLayoutTabGroups()) {
    for (const leaf of getAllLeaves(group.rootPanel)) {
      const tab = leaf.tabs.find((t) => t.id === tabId);
      if (!tab) continue;
      useAppStore.getState().closeTab(tab.id, leaf.id);
      showReopenToast(reopenPayloadForTab(tab));
      return true;
    }
  }
  return false;
}
