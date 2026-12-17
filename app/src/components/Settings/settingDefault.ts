/**
 * Default/changed state of one setting (#7893), passed to
 * `SettingsField`'s `defaultState` so every select, switch and number field
 * shows the same label-row marker: muted "Default" at the default, a
 * "Reset to default" button once changed.
 */
import { t } from "@/i18n/catalog";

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
}

/** Whether a stored value follows `defaultValue`: unset, or equal to it. */
export function followsDefault<T>(value: T | undefined, defaultValue: T): boolean {
  return value === undefined || value === defaultValue;
}

/** The default state of a switch whose stored value may be unset. */
export function switchDefault(
  value: boolean | undefined,
  defaultValue: boolean,
  onReset: () => void
): SettingDefaultState {
  return {
    isDefault: followsDefault(value, defaultValue),
    onReset,
    defaultText: t(defaultValue ? "settings.default.on" : "settings.default.off"),
  };
}

/** One option of a select, as far as its default marker needs it. */
interface LabelledOption {
  value: string;
  label: string;
}

/**
 * The default state of a select whose stored value may be unset; the default
 * option's label names the default in the reset button.
 */
export function selectDefault(
  value: string | undefined,
  defaultValue: string,
  options: readonly LabelledOption[],
  onReset: () => void
): SettingDefaultState {
  return {
    isDefault: followsDefault(value, defaultValue),
    onReset,
    defaultText: options.find((o) => o.value === defaultValue)?.label,
  };
}
