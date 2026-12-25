import type { AppSettings } from "@/types/connection";
import type { ConnectionConfig } from "@/types/generated/ConnectionConfig";
import { getWslDistroName } from "@/utils/shell-detection";
import { shellDisplayName } from "@/utils/shellLabels";

/**
 * The Default shell value for "Other shell…" (#7896): the local-shell schema's
 * own "custom" option, so a saved connection and the app-wide default name a
 * custom shell the same way.
 */
export const CUSTOM_SHELL = "custom";

/** A local shell's settings as a local-shell connection carries them. */
export interface LocalShellSettings {
  /** A detected shell kind, or {@link CUSTOM_SHELL}. */
  shell: string;
  /** The program to run, set only for {@link CUSTOM_SHELL}. */
  customShellPath?: string;
}

/** The trimmed custom path, or `undefined` when none is set. */
export function customDefaultShellPath(
  settings: Pick<AppSettings, "defaultCustomShellPath">
): string | undefined {
  const path = settings.defaultCustomShellPath?.trim();
  return path ? path : undefined;
}

/**
 * The local shell New terminal opens (#7896): Settings ▸ Default shell when
 * set — a detected shell, a WSL distribution (`wsl:<distro>`, #8845), or
 * "Other shell…" with its path, passed the way a saved local-shell connection
 * passes `customShellPath` — else the platform default. "Other shell…"
 * without a path yet falls back to the platform default.
 */
export function newTerminalShell(
  settings: Pick<AppSettings, "defaultShell" | "defaultCustomShellPath">,
  platformDefault: string
): LocalShellSettings {
  const configured = settings.defaultShell?.trim();
  if (configured === CUSTOM_SHELL) {
    const customShellPath = customDefaultShellPath(settings);
    return customShellPath ? { shell: CUSTOM_SHELL, customShellPath } : { shell: platformDefault };
  }
  return { shell: configured || platformDefault };
}

/** The program a {@link LocalShellSettings} runs, for naming its tab. */
export function localShellProgram(shell: LocalShellSettings): string {
  return shell.shell === CUSTOM_SHELL && shell.customShellPath
    ? shell.customShellPath
    : shell.shell;
}

/** What a new terminal tab opens: its title, session type and config. */
export interface NewTerminalTarget {
  /** The tab's title before numbering: the shell's display name. */
  title: string;
  /** `"local"`, or `"wsl"` for a WSL distribution. */
  connectionType: "local" | "wsl";
  config: ConnectionConfig;
}

/**
 * The tab a new terminal opens for `shell` (#8845): a WSL distribution
 * (`wsl:Ubuntu`) opens a WSL tab, so the file browser, the cwd probe and the
 * WSL error handling work as they do for a saved WSL connection; any other
 * shell opens a local tab.
 */
export function newTerminalTarget(shell: LocalShellSettings): NewTerminalTarget {
  const title = shellDisplayName(localShellProgram(shell));
  const distribution = getWslDistroName(shell.shell);
  if (distribution) {
    return { title, connectionType: "wsl", config: { type: "wsl", config: { distribution } } };
  }
  return { title, connectionType: "local", config: { type: "local", config: { ...shell } } };
}
