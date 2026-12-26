/**
 * The one list of local shell choices (#8845).
 *
 * The tab bar's "+" menu, the command palette's "New terminal: …" entries, the
 * Connections sidebar's "New ▾ ▸ New terminal" and Settings ▸ Default shell
 * all offer the same shells, in the same order and with the same names: the
 * detected shells, then the installed WSL distributions (`wsl:<distro>`,
 * named `WSL: Ubuntu` by {@link shellDisplayName}), then a custom shell.
 */

import type { AppSettings } from "@/types/connection";
import type { WslDistributionListing } from "@/types/generated/WslDistributionListing";
import {
  CUSTOM_SHELL,
  newTerminalShell,
  type LocalShellSettings,
} from "@/utils/defaultShellConfig";
import { getWslDistroName } from "@/utils/shell-detection";
import { shellDisplayName } from "@/utils/shellLabels";

/** One shell a new terminal can open. */
export interface LocalShellChoice {
  /** Stable key: the shell kind, `wsl:<distro>`, or `custom:<path>`. */
  key: string;
  /** The shell to open, as Settings ▸ Default shell stores it. */
  shell: LocalShellSettings;
  /** The shell's display name (`Zsh`, `WSL: Ubuntu`). */
  name: string;
  /** Whether a plain New terminal opens this shell. */
  isDefault: boolean;
  /** A WSL distribution: it opens a WSL tab. */
  wsl: boolean;
}

/**
 * Where the shell detection stands (#8979): `pending` until the first read
 * lands, `failed` when it could not be done, else `done`. A picker tells
 * "still looking" from "nothing found" by it.
 */
export type ShellDetection = "pending" | "failed" | "done";

/** The shell choices and what is known about the WSL distributions. */
export interface LocalShellChoices {
  choices: LocalShellChoice[];
  /** Where the shell detection stands, so an empty list can say why. */
  detection: ShellDetection;
  /**
   * Why the WSL distributions are missing from {@link choices}: the reason the
   * list could not be read (#8848), else `null`.
   */
  wslUnreadable: string | null;
}

/**
 * The shell values in picker order: the detected shells, then the listed WSL
 * distributions as `wsl:<distro>`. A detected `wsl:` entry is dropped so a
 * distribution never shows twice.
 */
export function localShellValues(
  shells: readonly string[],
  wsl: WslDistributionListing | null
): string[] {
  const detected = shells.filter((shell) => getWslDistroName(shell) === null);
  const distros = wsl?.state === "listed" ? wsl.distros : [];
  return [...detected, ...distros.map((distro) => `wsl:${distro}`)];
}

/** The reason the WSL distributions could not be read, or `null`. */
export function wslUnreadableReason(wsl: WslDistributionListing | null): string | null {
  return wsl?.state === "unreadable" ? wsl.reason : null;
}

/** What {@link buildLocalShellChoices} builds the list from. */
export interface LocalShellChoiceSources {
  /** The detected shells (`list_available_shells`). */
  shells: readonly string[];
  /** The WSL listing, or `null` before it has been read. */
  wsl: WslDistributionListing | null;
  /** Settings ▸ Default shell and its "Other shell…" path. */
  settings: Pick<AppSettings, "defaultShell" | "defaultCustomShellPath">;
  /** The platform default shell. */
  platformDefault: string;
  /** Where the shell detection stands; `done` when omitted. */
  detection?: ShellDetection;
}

/**
 * The shell choices a new terminal offers, the default one marked. A custom
 * default shell ("Other shell…" with a path) is offered last, under its
 * program's name.
 */
export function buildLocalShellChoices(sources: LocalShellChoiceSources): LocalShellChoices {
  const { shells, wsl, settings, platformDefault, detection = "done" } = sources;
  const resolved = newTerminalShell(settings, platformDefault);
  const choices: LocalShellChoice[] = localShellValues(shells, wsl).map((value) => ({
    key: value,
    shell: { shell: value },
    name: shellDisplayName(value),
    isDefault: resolved.shell === value,
    wsl: getWslDistroName(value) !== null,
  }));
  if (resolved.shell === CUSTOM_SHELL && resolved.customShellPath) {
    choices.push({
      key: `${CUSTOM_SHELL}:${resolved.customShellPath}`,
      shell: resolved,
      name: shellDisplayName(resolved.customShellPath),
      isDefault: true,
      wsl: false,
    });
  }
  return { choices, detection, wslUnreadable: wslUnreadableReason(wsl) };
}

/** The one label of a shell choice: `Zsh`, or `Zsh (default)` for the default. */
export function shellChoiceLabel(choice: LocalShellChoice): string {
  return choice.isDefault ? `${choice.name} (default)` : choice.name;
}

/** The command palette's entry for a choice: `New terminal: Fish`. */
export function newTerminalChoiceLabel(choice: LocalShellChoice): string {
  return `New terminal: ${shellChoiceLabel(choice)}`;
}

/** The disabled row of an empty shell list while the shells are still being looked for. */
export const SHELLS_PENDING_LABEL = "Looking for shells…";

/** The disabled row of an empty shell list once the look is over (or failed). */
export const NO_SHELLS_LABEL = "No other shells found";

/** The disabled row shown in place of the WSL distributions when they could not be read. */
export const WSL_UNREADABLE_LABEL = "WSL distributions could not be read";
