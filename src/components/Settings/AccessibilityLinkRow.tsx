import type { SettingsCategory } from "./settingsRegistry";
import { Button } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { SettingsField } from "./SettingsField";

interface AccessibilityLinkRowProps {
  /** The row label, e.g. "Text size". */
  label: string;
  /** One line stating the current value and where it is set. */
  hint: string;
  /** The Settings category that owns the setting. */
  category: SettingsCategory;
  /** The button text, e.g. "Open appearance". */
  action: string;
  /** Test id of the button; the hint gets `<id>-hint`. */
  "data-testid": string;
}

/**
 * A Settings ▸ Accessibility row for a setting that lives on another page
 * (#6550): it states the current value and opens the owning page, so the
 * Accessibility page lists every assistive control without duplicating state.
 */
export function AccessibilityLinkRow({
  label,
  hint,
  category,
  action,
  "data-testid": testId,
}: AccessibilityLinkRowProps) {
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  return (
    <SettingsField label={label} hint={hint} hintTestId={`${testId}-hint`}>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => openSettingsTab({ category })}
        aria-label={`${action}: ${label.toLowerCase()}`}
        data-testid={testId}
      >
        {action}
      </Button>
    </SettingsField>
  );
}
