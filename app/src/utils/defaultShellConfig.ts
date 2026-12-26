import type { AppSettings } from "@/types/connection";
import type { ConnectionConfig } from "@/types/generated/ConnectionConfig";
import { getWslDistroName } from "@/utils/shell-detection";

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

/**
 * What a new terminal tab opens: its session type and config. The tab's title
 * is the shell's display name, which the layout slice derives through
 * `shellLabels` (#8045).
 */
export interface NewTerminalTarget {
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
  const distribution = getWslDistroName(shell.shell);
  if (distribution) {
    return { connectionType: "wsl", config: { type: "wsl", config: { distribution } } };
  }
  return { connectionType: "local", config: { type: "local", config: { ...shell } } };
}

/**
 * Settings ▸ General ▸ New terminal starts in (#8847): `"home"` (the home
 * folder, or the workspace's directory) or `"current"` (the folder of the
 * current terminal, as Terminal.app opens a new tab).
 */
export type NewTerminalStartFolder = "home" | "current";

/** The New terminal starts in value while the setting is unset (#8847). */
export const DEFAULT_NEW_TERMINAL_START_FOLDER: NewTerminalStartFolder = "current";

/** The effective New terminal starts in value: unset or unknown reads as the default. */
export function resolveNewTerminalStartFolder(
  settings: Pick<AppSettings, "newTerminalStartFolder">
): NewTerminalStartFolder {
  const value = settings.newTerminalStartFolder;
  return value === "home" || value === "current" ? value : DEFAULT_NEW_TERMINAL_START_FOLDER;
}

/** The part of the active tab {@link newTerminalStartingDirectory} reads. */
export interface NewTerminalSourceTab {
  connectionType: string;
  contentType: string;
  config: ConnectionConfig;
}

/**
 * The folder a new terminal for `target` starts in (#8847), or `undefined` to
 * leave it to the shell's own default (home, or the workspace's directory).
 *
 * With "Folder of the current terminal" the new terminal starts where the
 * active tab's shell is, when that tab is a local or WSL terminal whose
 * directory is known (`cwd`, from OSC 7 / OSC 9;9 or the backend's probe).
 * The path is only handed to a shell of the same kind: a local tab's folder to
 * a local shell, a WSL tab's Linux path to the same WSL distribution. A
 * native shell never gets a Linux path, nor WSL a Windows one.
 *
 * A workspace default directory still wins for a local shell: the backend
 * fills it in when the new tab names no folder of its own.
 */
export function newTerminalStartingDirectory(input: {
  target: NewTerminalTarget;
  startFolder: NewTerminalStartFolder;
  activeTab: NewTerminalSourceTab | null;
  cwd: string | undefined;
  workspaceDirectory?: string;
}): string | undefined {
  const { target, startFolder, activeTab, workspaceDirectory } = input;
  const cwd = input.cwd?.trim();
  if (startFolder !== "current" || !activeTab || !cwd) return undefined;
  if (activeTab.contentType !== "terminal") return undefined;
  if (target.connectionType === "local") {
    if (workspaceDirectory?.trim()) return undefined;
    return activeTab.connectionType === "local" ? cwd : undefined;
  }
  if (activeTab.connectionType !== "wsl") return undefined;
  const from = activeTab.config.config.distribution;
  const to = target.config.config.distribution;
  return typeof from === "string" && from === to ? cwd : undefined;
}
