import type { AppSettings } from "@/types/connection";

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
 * set — a detected shell, or "Other shell…" with its path, passed the way a
 * saved local-shell connection passes `customShellPath` — else the platform
 * default. "Other shell…" without a path yet falls back to the platform
 * default.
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
