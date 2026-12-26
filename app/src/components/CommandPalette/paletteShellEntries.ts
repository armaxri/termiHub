import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import { getWslDistroName } from "@/utils/shell-detection";
import {
  newTerminalChoiceLabel,
  type LocalShellChoice,
  type LocalShellChoices,
} from "@/utils/localShellChoices";
import type { PaletteEntry } from "./paletteEntry";

/** What else finds a shell's entry: its name, its kind and, for WSL, the distribution. */
function shellAliases(choice: LocalShellChoice): string[] {
  const kind = choice.shell.customShellPath ?? choice.shell.shell;
  const distro = getWslDistroName(choice.shell.shell);
  return [
    choice.name,
    kind,
    ...(distro ? [distro, `${distro} WSL`] : []),
    "New shell",
    "Open shell",
  ];
}

/**
 * One "New terminal: <shell>" entry per local shell choice (#8845), the
 * default marked, so typing `fish`, `pwsh` or `ubuntu` finds it. Each opens
 * its shell in the active panel; a WSL distribution opens a WSL tab.
 */
export function shellChoiceEntries(
  list: LocalShellChoices,
  open: (choice: LocalShellChoice) => void
): PaletteEntry[] {
  return list.choices.map((choice) => ({
    kind: "command",
    key: `command:new-terminal:${choice.key}`,
    label: newTerminalChoiceLabel(choice),
    accelerator: null,
    available: true,
    aliases: shellAliases(choice),
    icon: FIRST_STEP_ACTIONS.newTerminal.icon,
    run: () => open(choice),
  }));
}
