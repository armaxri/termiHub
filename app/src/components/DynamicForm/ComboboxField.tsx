import type { SettingsField } from "@/types/schema";
import { Combobox, type ComboboxOption } from "@/components/ui";
import { tf } from "@/i18n/catalog";

/** Props for {@link ComboboxField}. */
interface ComboboxFieldProps {
  field: SettingsField;
  value: unknown;
  onChange: (v: unknown) => void;
  /** The schema's suggested values, in list order. */
  options: readonly ComboboxOption[];
  /** The control's `id`, `aria-describedby` and invalid state from DynamicField. */
  a11y: { id: string; describedBy?: string; invalid: boolean };
  testIdBase: string;
}

/**
 * A `combobox` schema field (#8757): free text with the schema's suggestions
 * behind the shared {@link Combobox} chevron. Any typed text is kept; an empty
 * field (or an option whose value is empty, such as "Auto") stores nothing, as
 * a plain text field does.
 */
export function ComboboxField({
  field,
  value,
  onChange,
  options,
  a11y,
  testIdBase,
}: ComboboxFieldProps) {
  return (
    <Combobox
      id={a11y.id}
      value={typeof value === "string" ? value : ""}
      onChange={(text) => onChange(text || undefined)}
      options={options}
      toggleLabel={tf("combobox.showSuggestions", { label: field.label })}
      placeholder={field.placeholder}
      aria-required={field.required || undefined}
      aria-describedby={a11y.describedBy}
      error={a11y.invalid}
      data-testid={testIdBase}
    />
  );
}
