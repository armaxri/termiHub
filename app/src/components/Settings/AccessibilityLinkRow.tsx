import type { SettingsCategory } from "./settingsRegistry";
import { SettingsField } from "./SettingsField";
import { SettingsPageLink } from "./SettingsPageLink";

interface AccessibilityLinkRowProps {
  /** The row label, e.g. "Text size". */
  label: string;
  /** One line stating the current value and where it is set. */
  hint: string;
  /** The Settings category that owns the setting. */
  category: SettingsCategory;
  /** The destination page, e.g. "Appearance settings" (#6559). */
  action: string;
  /** Test id of the button; the hint gets `<id>-hint`. */
  "data-testid": string;
}

/**
 * A Settings ▸ Accessibility row for a setting that lives on another page
 * (#6550): it states the current value and opens the owning page, so the
 * Accessibility page lists every assistive control without duplicating state.
 * The button names the destination and ends in a chevron so it reads as
 * navigation, not as an action such as opening a terminal (#6559).
 */
export function AccessibilityLinkRow({
  label,
  hint,
  category,
  action,
  "data-testid": testId,
}: AccessibilityLinkRowProps) {
  return (
    <SettingsField
      label={label}
      hint={hint}
      hintTestId={`${testId}-hint`}
      actions={
        <SettingsPageLink
          to={{ category }}
          aria-label={`${action}: ${label.toLowerCase()}`}
          data-testid={testId}
        >
          {action}
        </SettingsPageLink>
      }
    />
  );
}
