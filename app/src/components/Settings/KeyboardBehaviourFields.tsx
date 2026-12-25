import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { modKeyAccelerator } from "@/services/keybindings";
import { Select, Toggle, type SelectOption } from "@/components/ui";
import { isMac } from "@/utils/platform";
import type { CommandKeyMode } from "@/components/RemoteDesktop/keyboardInput";
import { SettingsField } from "./SettingsField";
import { registeredDefaultState } from "./settingDefaultRules";
import { settingAnchor } from "./settingsAnchors";

/** What the ⌘ Command key sends to a remote desktop on macOS (#6930). */
const COMMAND_KEY_OPTIONS: SelectOption[] = [
  { value: "ctrl", label: "Ctrl (⌘C copies, ⌘V pastes)" },
  { value: "meta", label: "Windows key" },
];

/** The registry ids of the fields below; the command key shows on macOS only. */
function keyboardFieldIds(): string[] {
  return [
    "terminalKeyPassthrough",
    "editorShortcutDelegation",
    ...(isMac() ? ["remoteDesktopCommandKey"] : []),
  ];
}

/** Whether a Settings search shows any of the keyboard switches. */
export function hasVisibleKeyboardField(visibleFields: Set<string>): boolean {
  return keyboardFieldIds().some((id) => visibleFields.has(id));
}

interface KeyboardBehaviourFieldsProps {
  /** The fields a Settings search matched; undefined shows them all. */
  visibleFields?: Set<string>;
}

/**
 * The switches on Settings ▸ Keyboard above the shortcut table: shell-key
 * passthrough, editor shortcut delegation and the remote-desktop ⌘ key. Each
 * marker reads its default from `settingDefaultRules` (#7925), so the
 * "changed" search lists exactly the ones that show Reset to default.
 */
export function KeyboardBehaviourFields({ visibleFields }: KeyboardBehaviourFieldsProps) {
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const settings = useProjectedSettings();

  const passthroughEnabled = settings.terminalKeyPassthrough !== false;
  const handleTogglePassthrough = useCallback(() => {
    updateSettingsWith((s) => ({ ...s, terminalKeyPassthrough: !passthroughEnabled }));
  }, [passthroughEnabled, updateSettingsWith]);

  const editorDelegationEnabled = settings.editorShortcutDelegation !== false;
  const handleToggleEditorDelegation = useCallback(() => {
    updateSettingsWith((s) => ({ ...s, editorShortcutDelegation: !editorDelegationEnabled }));
  }, [editorDelegationEnabled, updateSettingsWith]);

  const commandKey: CommandKeyMode = settings.remoteDesktopCommandKey ?? "ctrl";
  const handleCommandKeyChange = useCallback(
    (value: string) => {
      updateSettingsWith((s) => ({ ...s, remoteDesktopCommandKey: value as CommandKeyMode }));
    },
    [updateSettingsWith]
  );

  const show = (id: string) => !visibleFields || visibleFields.has(id);

  // Each reset stores "unset", so the setting follows its default again (#7897).
  return (
    <div className="settings-form">
      {show("terminalKeyPassthrough") && (
        <SettingsField
          anchor={settingAnchor("terminalKeyPassthrough")}
          label="Pass through shell keys when terminal is focused"
          hint={
            "Common shell, tmux, vim, and SSH keys (Ctrl+letter, Ctrl+\\, Alt+letter) are sent to the terminal instead of triggering an app shortcut while a terminal pane has focus."
          }
          defaultState={registeredDefaultState("terminalKeyPassthrough", settings, () => {
            void updateSettingsWith((s) => ({ ...s, terminalKeyPassthrough: undefined }));
          })}
        >
          <Toggle
            checked={passthroughEnabled}
            onCheckedChange={handleTogglePassthrough}
            data-testid="keyboard-settings-passthrough"
          />
        </SettingsField>
      )}
      {show("editorShortcutDelegation") && (
        <SettingsField
          anchor={settingAnchor("editorShortcutDelegation")}
          label="Let editor tabs handle their own editing shortcuts"
          hint={`When on, shortcuts like Find (${modKeyAccelerator("F")}), Replace, and Select All go to the focused editor or input instead of the global app while an editor tab is active.`}
          defaultState={registeredDefaultState("editorShortcutDelegation", settings, () => {
            void updateSettingsWith((s) => ({ ...s, editorShortcutDelegation: undefined }));
          })}
        >
          <Toggle
            checked={editorDelegationEnabled}
            onCheckedChange={handleToggleEditorDelegation}
            data-testid="keyboard-settings-editor-delegation"
          />
        </SettingsField>
      )}
      {isMac() && show("remoteDesktopCommandKey") && (
        <SettingsField
          anchor={settingAnchor("remoteDesktopCommandKey")}
          label="⌘ Command key in remote desktops sends"
          hint="Ctrl makes ⌘C, ⌘V, ⌘A and ⌘Z copy, paste, select all and undo on a Windows remote. With Ctrl, the remote desktop toolbar has a Send Windows key button."
          defaultState={registeredDefaultState(
            "remoteDesktopCommandKey",
            settings,
            () => {
              void updateSettingsWith((s) => ({ ...s, remoteDesktopCommandKey: undefined }));
            },
            { options: COMMAND_KEY_OPTIONS }
          )}
        >
          <Select
            data-testid="keyboard-settings-remote-command-key"
            value={commandKey}
            onChange={handleCommandKeyChange}
            options={COMMAND_KEY_OPTIONS}
          />
        </SettingsField>
      )}
    </div>
  );
}
