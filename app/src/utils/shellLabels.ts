/**
 * The one place a shell gets its display name (#6996, #8045).
 *
 * Every surface that names a shell goes through {@link shellDisplayName}:
 * Settings ▸ Default shell, the connection editor's Shell select and derived
 * name, the Session Picker, the status-bar chip, a new tab's title (local
 * `Zsh`, agent `pi · Bash`) and the recent-sessions title. So a user sees
 * "Zsh" in the tab and "Zsh" in the status bar, never "zsh" in one and "Zsh"
 * in the other. The stored value is always the raw kind or path; only the
 * label changes.
 */

import { ShellType } from "@/types/terminal";
import type { SelectOption } from "@/types/generated/SelectOption";
import { getWslDistroName } from "@/utils/shell-detection";
import { t } from "@/i18n/catalog";

/** Human-readable names for the local shell kinds reported by the backend. */
export const SHELL_LABELS: Record<string, string> = {
  bash: "Bash",
  zsh: "Zsh",
  cmd: "Command Prompt",
  // `powershell` stays "PowerShell" so saved connections read as before; on
  // Windows it is Windows PowerShell 5.1, next to `pwsh` (PowerShell 7, #3728).
  powershell: "PowerShell",
  pwsh: "PowerShell 7",
  gitbash: "Git Bash",
  fish: "Fish",
  nushell: "Nushell",
  custom: "Custom",
};

/**
 * Shell values that name a shell kind rather than a program path: the kinds
 * the backend resolves itself (`crates/core/src/session/shell.rs`,
 * `shell_to_command`). The connection editor saves a typed one as the kind,
 * not as a custom path (#9582).
 */
const SHELL_KINDS: ReadonlySet<string> = new Set([
  "zsh",
  "bash",
  "sh",
  "cmd",
  "powershell",
  "pwsh",
  "gitbash",
  "fish",
  "nushell",
]);

/** Whether `value` names a shell kind (`zsh`, `gitbash`, `wsl:Ubuntu`), not a path. */
export function isShellKind(value: string): boolean {
  return SHELL_KINDS.has(value) || value.startsWith("wsl:");
}

/**
 * Program names that name a shell kind under another id: the Nushell binary is
 * `nu`. Every other kind's program is its id (`zsh`, `pwsh`, `cmd`).
 */
const PROGRAM_KINDS: Readonly<Record<string, string>> = { nu: "nushell" };

/**
 * The display name of a shell: a local shell kind (`zsh` → `Zsh`, `pwsh` →
 * `PowerShell 7`, `wsl:Ubuntu` → `WSL: Ubuntu`) or a shell path, such as the
 * one an agent reports or a custom shell's (`/bin/bash` → `Bash`,
 * `C:\Windows\System32\cmd.exe` → `Command Prompt`). A program with no label
 * keeps its own name (`/usr/bin/xonsh` → `xonsh`); a missing shell reads
 * "Local shell".
 */
export function shellDisplayName(shell: ShellType | string | null | undefined): string {
  const name = shell?.trim();
  if (!name) return t("statusBar.local.unknownShell");
  const distro = getWslDistroName(name as ShellType);
  if (distro !== null) return `WSL: ${distro}`;
  const known = SHELL_LABELS[name];
  if (known) return known;
  const program = name
    .split(/[\\/]/u)
    .pop()
    ?.replace(/\.exe$/iu, "");
  if (!program) return t("statusBar.local.unknownShell");
  const kind = program.toLowerCase();
  return SHELL_LABELS[PROGRAM_KINDS[kind] ?? kind] ?? program;
}

/**
 * The text a shell picker's field shows for `value` (#9654): a shell kind by
 * its display name (`gitbash` → `Git Bash`), so the field names a shell the
 * way its list does; a typed path or any other text exactly as typed.
 */
export function shellFieldText(value: string): string {
  return isShellKind(value) ? shellDisplayName(value) : value;
}

/**
 * The value a shell picker stores for the text in its field (#9654), the
 * reverse of {@link shellFieldText}: a shell's display name, in any case,
 * stores its kind (`Git Bash` → `gitbash`, `WSL: Ubuntu` → `wsl:Ubuntu`);
 * any other text is stored as typed.
 */
export function shellValueFromText(text: string): string {
  if (isShellKind(text)) return text;
  const wsl = /^WSL: (.+)$/iu.exec(text);
  if (wsl) return `wsl:${wsl[1]}`;
  const name = text.toLowerCase();
  for (const kind of SHELL_KINDS) {
    if (shellDisplayName(kind).toLowerCase() === name) return kind;
  }
  return text;
}

/**
 * The display name of the shell a local connection's config (`shell`,
 * `shellType`, `customShellPath`) opens: a custom
 * shell is named after its program (`/opt/homebrew/bin/fish` → `Fish`), any
 * other by {@link shellDisplayName}. Tab titles, the status-bar chip, the
 * recent-sessions title and the editor's derived name all use it.
 */
export function localShellDisplayName(config: object | null | undefined): string {
  const fields = (config ?? {}) as Record<string, unknown>;
  const text = (key: string) => {
    const value = fields[key];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };
  const shell = text("shell") ?? text("shellType");
  const custom = shell === "custom" ? text("customShellPath") : undefined;
  return shellDisplayName(custom ?? shell);
}

/**
 * Label a shell for a picker, marking the default one: `Zsh (default)`.
 *
 * Pickers that offer the user's default shell (the connection editor, the
 * Session Picker) use the plain `default` marker. Settings ▸ Default shell is
 * where that default is chosen, so it marks the *platform* default instead.
 */
export function getShellLabel(
  shell: ShellType | string,
  defaultShell: ShellType | string | undefined,
  marker: "default" | "platform default" = "default"
): string {
  const label = shellDisplayName(shell);
  return shell === defaultShell ? `${label} (${marker})` : label;
}

/**
 * The default shell among `available`: the one chosen in Settings ▸ Default
 * shell when this host has it, else the platform default, else the first one.
 * `undefined` only when nothing is available.
 */
export function effectiveDefaultShell(
  configured: string | undefined,
  platformDefault: string | undefined,
  available: readonly string[]
): string | undefined {
  if (configured && available.includes(configured)) return configured;
  if (platformDefault && available.includes(platformDefault)) return platformDefault;
  return available[0];
}

/**
 * The connection editor's Shell options with display names: each detected
 * shell is labelled by {@link getShellLabel}, the default marked; the value is
 * unchanged. Options that are not a shell kind (the trailing "Custom..."
 * entry) keep their own label, and the muted binary path stays as it is.
 */
export function labelShellOptions(
  options: readonly SelectOption[],
  defaultShell: string | undefined
): SelectOption[] {
  return options.map((option) =>
    option.value === "custom"
      ? option
      : { ...option, label: getShellLabel(option.value, defaultShell) }
  );
}
