import { Settings } from "lucide-react";
import type { ToolbarMenuEntry } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { DEFAULT_SHELL_ANCHOR } from "@/components/Settings/settingsAnchors";
import { useAppStore } from "@/store/appStore";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import {
  NO_SHELLS_LABEL,
  SHELLS_FAILED_LABEL,
  SHELLS_PENDING_LABEL,
  shellChoiceLabel,
  shellsFailedReason,
  WSL_UNREADABLE_LABEL,
  wslUnreadableMenuReason,
  type LocalShellChoice,
  type LocalShellChoices,
} from "@/utils/localShellChoices";

/** The shell menu's last row (#9035): it leads to the setting "+" follows. */
export const CHOOSE_DEFAULT_SHELL_LABEL = "Choose default shell…";

/**
 * Open Settings ▸ General ▸ Default shell with its control focused, through
 * the shared Settings deep link (#6476, #9035).
 */
export function openDefaultShellSetting(): void {
  useAppStore.getState().openSettingsTab({ category: "general", section: DEFAULT_SHELL_ANCHOR });
}

/**
 * The menu rows of the local shell choices (#8845): one row per shell,
 * labelled by {@link shellChoiceLabel}, and a disabled row in place of the
 * WSL distributions when their list could not be read, off with the known
 * reason (#10269). The tab bar's "+ ▾" and the Connections sidebar's
 * New ▾ ▸ New terminal both render these rows, so the shells look and order
 * the same in both. An empty list shows one disabled row that says why
 * (#8979): "Looking for shells…" while the first detection is in flight,
 * "Couldn't look for shells" (off with the error and how to retry, #10269)
 * when it failed, else "No other shells found" — never an empty menu.
 * After a separator, the last row, "Choose default shell…", opens the Default
 * shell setting that decides which shell "+" opens (#9035). It runs once the
 * menu has closed, so the closing menu does not pull the focus back from the
 * setting's control. The disabled rows carry the shell rows' icon, so their
 * labels and reasons line up with the shells' labels.
 *
 * `testIdPrefix` names each row `<prefix>-<key>` (`terminal-view-shell-zsh`,
 * `terminal-view-shell-wsl:Ubuntu`, `terminal-view-shell-choose-default`);
 * the disabled rows are `<prefix>-empty`, `<prefix>-failed` and
 * `<prefix>-wsl-unreadable`.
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
  if (entries.length === 0 && list.detection === "failed") {
    entries.push({
      id: "shells-failed",
      label: SHELLS_FAILED_LABEL,
      icon: <Icon size={ICON_SIZE.sm} />,
      onSelect: () => {},
      disabled: true,
      disabledReason: shellsFailedReason(list.detectionError),
      testId: `${testIdPrefix}-failed`,
    });
  } else if (entries.length === 0) {
    entries.push({
      id: "no-shells",
      label: list.detection === "pending" ? SHELLS_PENDING_LABEL : NO_SHELLS_LABEL,
      icon: <Icon size={ICON_SIZE.sm} />,
      onSelect: () => {},
      disabled: true,
      testId: `${testIdPrefix}-empty`,
    });
  }
  if (list.wslUnreadable !== null) {
    entries.push({
      id: "wsl-unreadable",
      label: WSL_UNREADABLE_LABEL,
      icon: <Icon size={ICON_SIZE.sm} />,
      onSelect: () => {},
      disabled: true,
      disabledReason: wslUnreadableMenuReason(list.wslUnreadable),
      testId: `${testIdPrefix}-wsl-unreadable`,
    });
  }
  entries.push(
    { type: "separator", id: "default-shell-separator" },
    {
      id: "choose-default-shell",
      label: CHOOSE_DEFAULT_SHELL_LABEL,
      icon: <Settings size={ICON_SIZE.sm} />,
      onSelect: openDefaultShellSetting,
      afterClose: true,
      testId: `${testIdPrefix}-choose-default`,
    }
  );
  return entries;
}
