import { RotateCcw } from "lucide-react";
import { Badge, Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import "./SettingDefaultMarker.css";

export interface SettingDefaultMarkerProps {
  /** Whether the setting currently follows its built-in default. */
  isDefault: boolean;
  /** Returns the setting to its default (stores "unset"). */
  onReset: () => void;
  /** The field's visible label, used in the reset button's accessible name. */
  name: string;
  /** The default value as shown to the user (e.g. "14"); omitted for long defaults. */
  defaultText?: string;
  /** Prefix for the `-default` tag and `-reset` button test ids. */
  "data-testid"?: string;
  /** Exact id of the Default tag, for ids that put the prefix first (`keybinding-default-<action>`). */
  defaultTestId?: string;
  /** Exact id of the reset button (e.g. `keybinding-reset-<action>`). */
  resetTestId?: string;
}

/**
 * The label-row marker of a setting that follows a built-in default (#5632).
 * At the default it is the shared neutral status `Badge` reading "Default"
 * (#9674), a read-only tag with no hover; once the value is overridden it
 * becomes an explicit "Reset to default" button. It sits on the label row (via
 * `SettingsField`'s `labelAccessory`), so the control below spans the same
 * width as every other control on the page.
 */
export function SettingDefaultMarker({
  isDefault,
  onReset,
  name,
  defaultText,
  "data-testid": testId,
  defaultTestId,
  resetTestId,
}: SettingDefaultMarkerProps) {
  const defaultId = defaultTestId ?? (testId ? `${testId}-default` : undefined);
  const resetId = resetTestId ?? (testId ? `${testId}-reset` : undefined);
  if (isDefault) {
    return (
      <Badge className="settings-default-marker__tag" data-testid={defaultId}>
        {t("settings.default.tag")}
      </Badge>
    );
  }
  const resetLabel =
    defaultText !== undefined
      ? tf("settings.default.resetLabelWithValue", {
          name: name.toLowerCase(),
          value: defaultText,
        })
      : tf("settings.default.resetLabel", { name: name.toLowerCase() });
  return (
    <Button
      variant="ghost"
      size="sm"
      className="settings-default-marker__reset"
      icon={<RotateCcw size={ICON_SIZE.xs} aria-hidden="true" />}
      onClick={onReset}
      aria-label={resetLabel}
      data-testid={resetId}
    >
      {t("settings.default.reset")}
    </Button>
  );
}
