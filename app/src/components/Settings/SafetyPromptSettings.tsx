import { isSettingAtDefault, registeredDefaultState } from "./settingDefaultRules";
import { AppSettings } from "@/types/connection";
import { Select, Toggle } from "@/components/ui";
import {
  CLOSE_LIVE_SESSION_CONFIRM_CHOICES,
  DEFAULT_CLOSE_LIVE_SESSION_CONFIRM,
  resolveCloseConfirm,
  type CloseLiveSessionConfirm,
} from "@/utils/closeConfirm";
import {
  DEFAULT_SHELL_EXIT_TAB_ACTION,
  SHELL_EXIT_TAB_ACTION_CHOICES,
  resolveShellExitTabAction,
  type ShellExitTabAction,
} from "@/utils/closeTabOnExit";
import { getActionAccelerator } from "@/services/keybindings";
import { SettingDefaultMarker } from "./SettingDefaultMarker";
import { SettingsField } from "./SettingsField";
import type { SettingsUpdate } from "./GeneralSettings";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { settingAnchor } from "./settingsAnchors";

/** Visible label of each close-confirm choice, in sentence case. */
export const CLOSE_CONFIRM_LABELS: Record<CloseLiveSessionConfirm, string> = {
  running: "Only when a program is running",
  always: "Always",
  shortcut: "Only for keyboard shortcuts",
  pointer: "Only for mouse closes",
  never: "Never",
};

/** Visible label of each clean-exit choice (#6751). */
export const SHELL_EXIT_TAB_ACTION_LABELS: Record<ShellExitTabAction, string> = {
  close: "Close the tab",
  keep: "Keep the tab open",
};

/**
 * The "Ask before closing a live session" help. It names the effective
 * close-tab key (#7188): Cmd+W on macOS, Ctrl+Shift+W on Windows and Linux,
 * or the user's own binding. An unbound close tab is not named.
 */
export function closeLiveSessionConfirmHelp(): string {
  const closeTab = getActionAccelerator("close-tab");
  const example = closeTab ? ` (e.g. ${closeTab})` : "";
  return (
    "“Only when a program is running” lets a shell sitting at its prompt close at once; " +
    "it needs shell integration to tell, so a shell without it still asks. " +
    `Keyboard shortcuts are the close-tab and close-group shortcuts${example}. ` +
    "Mouse closes are the tab X, middle-click, the Close menu item and the panel close " +
    "button. Tabs with nothing running close at once, with Reopen. Unsaved editors always ask."
  );
}

interface SafetyPromptSettingsProps {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
  visibleFields?: Set<string>;
}

/**
 * Settings panel section for the confirmation and warning prompts that guard
 * destructive or expensive actions. Split out of the former overloaded "General"
 * category. The two overlapping close toggles (shortcut vs. pointer)
 * became one "Ask before closing a live session" choice, so which one wins on
 * the close-tab key is no longer a question (#5844).
 */
export function SafetyPromptSettings({
  settings,
  onChange,
  visibleFields,
}: SafetyPromptSettingsProps) {
  const show = (field: string) => !visibleFields || visibleFields.has(field);

  return (
    <>
      {(show("closeLiveSessionConfirm") ||
        show("shellExitTabAction") ||
        show("confirmCloseBackgroundTab")) && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Close confirmations</SettingsSectionHeading>

          {show("closeLiveSessionConfirm") && (
            <SettingsField
              anchor={settingAnchor("closeLiveSessionConfirm")}
              label="Ask before closing a live session"
              hint="When closing a tab, panel or group that holds a running session asks first."
              hintTestId="settings-close-live-session-confirm-hint"
              help={closeLiveSessionConfirmHelp()}
              helpTestId="settings-close-live-session-confirm-help"
              labelAccessory={
                <SettingDefaultMarker
                  isDefault={isSettingAtDefault("closeLiveSessionConfirm", settings)}
                  onReset={() =>
                    onChange((prev) => ({ ...prev, closeLiveSessionConfirm: undefined }))
                  }
                  name="Ask before closing a live session"
                  defaultText={CLOSE_CONFIRM_LABELS[DEFAULT_CLOSE_LIVE_SESSION_CONFIRM]}
                  data-testid="settings-close-live-session-confirm"
                />
              }
            >
              <Select
                value={resolveCloseConfirm(settings)}
                onChange={(value) =>
                  onChange((prev) => ({
                    ...prev,
                    closeLiveSessionConfirm: value as CloseLiveSessionConfirm,
                  }))
                }
                options={CLOSE_LIVE_SESSION_CONFIRM_CHOICES.map((value) => ({
                  value,
                  label: CLOSE_CONFIRM_LABELS[value],
                }))}
                data-testid="settings-close-live-session-confirm"
              />
            </SettingsField>
          )}

          {show("shellExitTabAction") && (
            <SettingsField
              anchor={settingAnchor("shellExitTabAction")}
              label="When a shell exits normally"
              hint="What happens to a local, WSL or Docker shell tab when you end the shell with exit or Ctrl+D."
              hintTestId="settings-shell-exit-tab-action-hint"
              help="Closing offers Reopen. A shell that exits with an error, a dropped connection and an SSH logout always keep the tab, so you can see what happened."
              helpTestId="settings-shell-exit-tab-action-help"
              labelAccessory={
                <SettingDefaultMarker
                  isDefault={isSettingAtDefault("shellExitTabAction", settings)}
                  onReset={() => onChange((prev) => ({ ...prev, shellExitTabAction: undefined }))}
                  name="When a shell exits normally"
                  defaultText={SHELL_EXIT_TAB_ACTION_LABELS[DEFAULT_SHELL_EXIT_TAB_ACTION]}
                  data-testid="settings-shell-exit-tab-action"
                />
              }
            >
              <Select
                value={resolveShellExitTabAction(settings)}
                onChange={(value) =>
                  onChange((prev) => ({
                    ...prev,
                    shellExitTabAction: value as ShellExitTabAction,
                  }))
                }
                options={SHELL_EXIT_TAB_ACTION_CHOICES.map((value) => ({
                  value,
                  label: SHELL_EXIT_TAB_ACTION_LABELS[value],
                }))}
                data-testid="settings-shell-exit-tab-action"
              />
            </SettingsField>
          )}

          {show("confirmCloseBackgroundTab") && (
            <SettingsField
              anchor={settingAnchor("confirmCloseBackgroundTab")}
              label="Ask before closing a background session tab"
              hint="Closing only detaches the tab; the session keeps running."
              help="Without it, the tab closes at once with a notice that offers Reattach and Show in sidebar. With it, closing asks first, however the tab is closed, including the keyboard shortcut."
              hintTestId="settings-confirm-close-background-tab-hint"
              helpTestId="settings-confirm-close-background-tab-help"
              defaultState={registeredDefaultState("confirmCloseBackgroundTab", settings, () =>
                onChange((prev) => ({ ...prev, confirmCloseBackgroundTab: undefined }))
              )}
            >
              <Toggle
                checked={settings.confirmCloseBackgroundTab ?? false}
                onCheckedChange={(checked) =>
                  onChange((prev) => ({ ...prev, confirmCloseBackgroundTab: checked }))
                }
                data-testid="settings-confirm-close-background-tab"
              />
            </SettingsField>
          )}
        </div>
      )}

      {show("warnMultiLinePaste") && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Paste confirmations</SettingsSectionHeading>
          <SettingsField
            anchor={settingAnchor("warnMultiLinePaste")}
            label="Ask before a multi-line paste"
            hint="Ask before pasting several lines into a terminal that runs each line as it arrives."
            help="Applies when the program in the terminal has bracketed paste off, as serial consoles, telnet devices and plain sh do. Shells with bracketed paste on receive the paste as text and never ask. Pastes over 5,000 characters always ask."
            hintTestId="settings-warn-multi-line-paste-hint"
            helpTestId="settings-warn-multi-line-paste-help"
            defaultState={registeredDefaultState("warnMultiLinePaste", settings, () =>
              onChange((prev) => ({ ...prev, warnMultiLinePaste: undefined }))
            )}
          >
            <Toggle
              checked={settings.warnMultiLinePaste ?? true}
              onCheckedChange={(checked) =>
                onChange((prev) => ({ ...prev, warnMultiLinePaste: checked }))
              }
              data-testid="settings-warn-multi-line-paste"
            />
          </SettingsField>
        </div>
      )}

      {show("confirmUndoableDelete") && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Delete confirmations</SettingsSectionHeading>
          <SettingsField
            anchor={settingAnchor("confirmUndoableDelete")}
            label="Confirm before deletes that can be undone"
            hint="Ask before deleting a connection or folder, a custom theme, an idle tunnel or file server."
            help="The Undo toast appears either way, so the delete can still be undone. Deleting several connections, or one that others use, always asks."
            hintTestId="settings-confirm-undoable-delete-hint"
            helpTestId="settings-confirm-undoable-delete-help"
            defaultState={registeredDefaultState("confirmUndoableDelete", settings, () =>
              onChange((prev) => ({ ...prev, confirmUndoableDelete: undefined }))
            )}
          >
            <Toggle
              checked={settings.confirmUndoableDelete ?? true}
              onCheckedChange={(checked) =>
                onChange((prev) => ({ ...prev, confirmUndoableDelete: checked }))
              }
              data-testid="settings-confirm-undoable-delete"
            />
          </SettingsField>
        </div>
      )}

      {(show("warnLargePortScan") || show("warnLargePingSweep")) && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Network operation warnings</SettingsSectionHeading>

          {show("warnLargePortScan") && (
            <SettingsField
              anchor={settingAnchor("warnLargePortScan")}
              label="Warn before a large port check"
              hint="Warn before a port check that probes very many hosts and ports."
              help="The warning shows before the scan starts, when it would probe a very large number of host and port combinations."
              hintTestId="settings-warn-large-port-scan-hint"
              helpTestId="settings-warn-large-port-scan-help"
              defaultState={registeredDefaultState("warnLargePortScan", settings, () =>
                onChange((prev) => ({ ...prev, warnLargePortScan: undefined }))
              )}
            >
              <Toggle
                checked={settings.warnLargePortScan ?? true}
                onCheckedChange={(checked) =>
                  onChange((prev) => ({ ...prev, warnLargePortScan: checked }))
                }
                data-testid="settings-warn-large-port-scan"
              />
            </SettingsField>
          )}

          {show("warnLargePingSweep") && (
            <SettingsField
              anchor={settingAnchor("warnLargePingSweep")}
              label="Warn before a large ping sweep"
              hint="Warn before a Ping Sweep across a very large number of hosts."
              help="For example a sweep across a wide CIDR block. The warning shows before the sweep starts."
              hintTestId="settings-warn-large-ping-sweep-hint"
              helpTestId="settings-warn-large-ping-sweep-help"
              defaultState={registeredDefaultState("warnLargePingSweep", settings, () =>
                onChange((prev) => ({ ...prev, warnLargePingSweep: undefined }))
              )}
            >
              <Toggle
                checked={settings.warnLargePingSweep ?? true}
                onCheckedChange={(checked) =>
                  onChange((prev) => ({ ...prev, warnLargePingSweep: checked }))
                }
                data-testid="settings-warn-large-ping-sweep"
              />
            </SettingsField>
          )}
        </div>
      )}
    </>
  );
}
