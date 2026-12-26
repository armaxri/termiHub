import type { ToolbarMenuEntry } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import {
  NO_SHELLS_LABEL,
  SHELLS_PENDING_LABEL,
  shellChoiceLabel,
  WSL_UNREADABLE_LABEL,
  type LocalShellChoice,
  type LocalShellChoices,
} from "@/utils/localShellChoices";

/**
 * The menu rows of the local shell choices (#8845): one row per shell,
 * labelled by {@link shellChoiceLabel}, and a disabled row in place of the
 * WSL distributions when their list could not be read. The tab bar's "+ ▾"
 * and the Connections sidebar's New ▾ ▸ New terminal both render these rows,
 * so the shells look and order the same in both. An empty list shows one
 * disabled row that says why (#8979): "Looking for shells…" while the first
 * detection is in flight, else "No other shells found" — never an empty menu.
 *
 * `testIdPrefix` names each row `<prefix>-<key>` (`terminal-view-shell-zsh`,
 * `terminal-view-shell-wsl:Ubuntu`).
 */
export function shellChoiceMenuEntries(
  list: LocalShellChoices,
  onPick: (choice: LocalShellChoice) => void,
  testIdPrefix: string
): ToolbarMenuEntry[] {
  const Icon = FIRST_STEP_ACTIONS.newTerminal.icon;
  const entries: ToolbarMenuEntry[] = list.choices.map((choice) => ({
    id: choice.key,
    label: shellChoiceLabel(choice),
    icon: <Icon size={ICON_SIZE.sm} />,
    onSelect: () => onPick(choice),
    testId: `${testIdPrefix}-${choice.key}`,
  }));
  if (entries.length === 0) {
    entries.push({
      id: "no-shells",
      label: list.detection === "pending" ? SHELLS_PENDING_LABEL : NO_SHELLS_LABEL,
      onSelect: () => {},
      disabled: true,
      testId: `${testIdPrefix}-empty`,
    });
  }
  if (list.wslUnreadable !== null) {
    entries.push({
      id: "wsl-unreadable",
      label: WSL_UNREADABLE_LABEL,
      onSelect: () => {},
      disabled: true,
      testId: `${testIdPrefix}-wsl-unreadable`,
    });
  }
  return entries;
}
