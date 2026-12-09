/**
 * The one place a local shell kind gets its display name (#6996).
 *
 * Settings ▸ Default shell, the connection editor's Shell select, the Session
 * Picker and the status-bar chip all label shells through
 * {@link shellDisplayName}, so a Windows user sees "Git Bash" everywhere, not
 * "gitbash" in one place and "Git Bash" in another. The stored value is always
 * the raw kind; only the label changes.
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

/** The display name of a shell kind: `Zsh`, `PowerShell 7`, `WSL: Ubuntu`. */
export function shellDisplayName(shell: ShellType | string | undefined): string {
  const name = shell?.trim();
  if (!name) return t("statusBar.local.unknownShell");
  const distro = getWslDistroName(name as ShellType);
  if (distro !== null) return `WSL: ${distro}`;
  return SHELL_LABELS[name] ?? name;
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
