/**
 * Close a shell tab when its shell exits normally (#6751).
 *
 * Typing `exit` (or Ctrl+D) ends a shell on purpose; Windows Terminal, iTerm2,
 * Terminal.app and VS Code all close the tab then. The
 * `shellExitTabAction` setting chooses between that (`"close"`, the default)
 * and keeping the tab on its session-end strip (`"keep"`).
 *
 * Only a *clean* exit closes: not ended by the user, no link end cause, and
 * either exit code 0 or a shell that ended at its prompt (#6992, see
 * {@link endedAtPromptWithLastStatus}). bash, zsh and fish exit with the status
 * of the last command on a bare `exit` or Ctrl+D, so `exit` after a failed
 * `grep` (1) or a Ctrl+C'd command (130) is still the user ending the shell.
 * Any other non-zero exit, a dropped link, a crash or an unknown status keeps
 * the tab and its strip, so failures stay visible; so does `exit 3` typed on
 * purpose. Only local shells, WSL shells and Docker shells close: an SSH
 * logout, a serial or telnet session and an agent session keep their tab. The
 * closed tab joins the usual Reopen toast. A shell that ended inside the start
 * window never started, whatever its code (#8846): its tab stays on the
 * start-failed strip.
 */
import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { currentSettingsView } from "@/store/settingsBridge";
import { getAllLeaves } from "@/utils/panelTree";
import { reopenPayloadForTab, showReopenToast } from "@/utils/reopenTab";
import { endedInStartWindow } from "@/components/Terminal/shellStartFailure";
import type { ShellEndState } from "@/services/commandMarks";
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
const CLOSE_ON_EXIT_TYPES: ReadonlySet<string> = new Set(["local", "wsl", "docker"]);

/** A typed line that ends the shell with the last command's status: `exit`, `logout`. */
const BARE_EXIT_LINE = /^(?:exit|logout)\s*;?$/;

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
  /**
   * What the shell's OSC 133 marks said when it ended (#6992); `null` or
   * absent without shell integration.
   */
  shellEnd?: ShellEndState | null;
  /**
   * How long the session ran before it ended, when known (#8846). An end
   * inside the start window is a shell that never started, not one ended.
   */
  uptimeMs?: number;
}

/**
 * Whether a non-zero exit is the shell ending at its prompt with the status of
 * its last command (#6992): the code equals the last `D;<code>` mark, and no
 * command was running, or the running one is a bare `exit`/`logout`. That is
 * Ctrl+D or `exit` after a failed or interrupted command. `exit 3` typed on
 * purpose, a command that took the shell down, and a shell without command
 * marks (or whose typed line is unknown, as in fish) do not qualify.
 */
export function endedAtPromptWithLastStatus(
  exitCode: number | null,
  shellEnd: ShellEndState | null | undefined
): boolean {
  if (exitCode === null || !shellEnd || shellEnd.lastStatus !== exitCode) return false;
  const { pending } = shellEnd;
  return pending === null || (pending.line !== null && BARE_EXIT_LINE.test(pending.line));
}

/** Whether a session end is a shell the user ended normally, on a transport that closes. */
export function isCleanShellExit(facts: ShellExitFacts): boolean {
  if (facts.reason === "killed" || facts.endCause != null || facts.persistent) return false;
  if (!CLOSE_ON_EXIT_TYPES.has(facts.connectionType)) return false;
  if (endedInStartWindow(facts.uptimeMs)) return false;
  if (facts.exitCode === 0) return facts.reason === "clean";
  return endedAtPromptWithLastStatus(facts.exitCode, facts.shellEnd);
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
