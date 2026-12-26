import { useRef, useState } from "react";
import type { SettingsField } from "@/types/schema";
import type { SelectOption } from "@/types/generated/SelectOption";
import { Field, NumberInput, Select } from "@/components/ui";
import { t } from "@/i18n/catalog";

/** The select value that reveals the custom-rate input. */
export const CUSTOM_BAUD_VALUE = "custom";

interface BaudRateFieldProps {
  field: SettingsField;
  value: unknown;
  onChange: (v: unknown) => void;
  /** The common rates the schema lists. */
  options: SelectOption[];
  /** The control's `id`, `aria-describedby` and invalid state from DynamicField. */
  a11y: { id: string; describedBy?: string; invalid: boolean };
  testIdBase: string;
}

/** A stored rate (numeric string or number) as its string form, or `""`. */
function rateText(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The serial baud rate picker (#6931): the common rates in a dropdown, plus
 * "Custom…", which reveals a number input for any other rate. A stored rate
 * outside the list opens in custom mode, so it is shown, not lost. The value
 * is stored as a numeric string, like a picked option; the schema validates
 * it to a positive whole number.
 */
export function BaudRateField({
  field,
  value,
  onChange,
  options,
  a11y,
  testIdBase,
}: BaudRateFieldProps) {
  const text = rateText(value);
  const listed = options.some((o) => o.value === text);
  // Custom mode sticks once chosen, even while the typed rate happens to
  // match a listed one, so typing "9600" does not snap the input away.
  const [customChosen, setCustomChosen] = useState(false);
  const custom = customChosen || (text !== "" && !listed);
  const inputRef = useRef<HTMLInputElement>(null);
  const customId = `${a11y.id}-custom`;

  const selectOptions = [...options, { value: CUSTOM_BAUD_VALUE, label: t("baudRate.custom") }];

  return (
    <div className="settings-form__baud-rate">
      <Select
        id={a11y.id}
        value={custom ? CUSTOM_BAUD_VALUE : text || undefined}
        onChange={(v) => {
          if (v === CUSTOM_BAUD_VALUE) {
            setCustomChosen(true);
            // Focus once the input has rendered.
            requestAnimationFrame(() => inputRef.current?.focus());
            return;
          }
          setCustomChosen(false);
          onChange(v);
        }}
        options={selectOptions}
        aria-label={field.label}
        aria-describedby={custom ? undefined : a11y.describedBy}
        aria-invalid={custom ? undefined : a11y.invalid}
        placeholder={field.placeholder}
        matchTriggerWidth
        data-testid={testIdBase}
      />
      {custom && (
        // A labelled field of its own (#9105): a bare number box under the
        // select said neither what it was nor its unit.
        <Field
          variant="settings"
          className="settings-form__baud-rate-custom"
          label={t("baudRate.customLabel")}
          htmlFor={customId}
          labelTestId={`${testIdBase}-custom-label`}
        >
          <NumberInput
            ref={inputRef}
            id={customId}
            className="settings-form__input--narrow"
            value={text === "" || Number.isNaN(Number(text)) ? "" : Number(text)}
            onValueChange={(v) => onChange(v === "" ? "" : String(v))}
            min={1}
            step={1}
            inputMode="numeric"
            placeholder={t("baudRate.customPlaceholder")}
            aria-required={field.required || undefined}
            aria-describedby={a11y.describedBy}
            error={a11y.invalid}
            data-testid={`${testIdBase}-custom`}
          />
        </Field>
      )}
    </div>
  );
}
