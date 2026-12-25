/**
 * Default/changed state of one setting (#7893), passed to
 * `SettingsField`'s `defaultState` so every select, switch and number field
 * shows the same label-row marker: muted "Default" at the default, a
 * "Reset to default" button once changed. Pages build it with
 * `registeredDefaultState` from `settingDefaultRules` (#7925).
 */
export interface SettingDefaultState {
  /** Whether the setting currently follows its built-in default. */
  isDefault: boolean;
  /** Returns the setting to its default. Store "unset" where the key is optional. */
  onReset: () => void;
  /** The default as shown to the user, named in the reset button's accessible name. */
  defaultText?: string;
  /**
   * Test-id prefix of the marker (`<prefix>-default`, `<prefix>-reset`).
   * Defaults to the field's control `data-testid`.
   */
  testId?: string;
  /**
   * The registry id the state was built for (`registeredDefaultState`), so a
   * reset can offer Undo for exactly the fields it changed (#8912).
   */
  settingId?: string;
}
