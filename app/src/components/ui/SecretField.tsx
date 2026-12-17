import React, { useId } from "react";
import { PasswordInput } from "@/components/PasswordInput/PasswordInput";
import { Field } from "./Field";
import type { FieldHintVariant, FieldVariant } from "./Field";

/**
 * Props for {@link SecretField}. There is deliberately no `placeholder`: a
 * secret field carries its meaning in a visible label, never in text that
 * disappears on the first keystroke (#8081).
 */
export interface SecretFieldProps {
  /** Visible label above the field; also the input's accessible name. */
  label: string;
  /** Input id. Defaults to a generated id; set it when other code targets the input. */
  id?: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  /** Decorative required marker after the label (the input gets `aria-required`). */
  required?: boolean;
  /**
   * Autofill hint. `"current-password"` for a secret the user already has,
   * `"new-password"` for one being chosen. Defaults to `"off"`.
   */
  autoComplete?: "off" | "current-password" | "new-password";
  /** Explanatory text below the field. */
  hint?: React.ReactNode;
  hintVariant?: FieldHintVariant;
  hintId?: string;
  /** Validation message; renders the error state and links it to the input. */
  error?: React.ReactNode;
  errorId?: string;
  errorTestId?: string;
  /** Marks the input invalid without a message of its own (e.g. a dialog-level error). */
  "aria-invalid"?: boolean;
  /** Extra ids describing the input (a checklist, a dialog-level error). */
  "aria-describedby"?: string;
  /** Field style: the default form field or the compact settings field. */
  variant?: FieldVariant;
  /** Extra class names for the field wrapper. */
  className?: string;
  /** Extra class names for the input. */
  inputClassName?: string;
  /** Test hook on the input. */
  "data-testid"?: string;
  /** Test hook on the field wrapper. */
  fieldTestId?: string;
  /** Test hook on the label. */
  labelTestId?: string;
}

/**
 * The one secret field for every password and passphrase prompt (#8081):
 * a visible label above the input, no placeholder, a show/hide toggle and the
 * Caps Lock warning from {@link PasswordInput}, and the shared {@link Field}
 * error/hint wiring. Prompts use this instead of composing `Field` and
 * `PasswordInput` by hand, so every secret prompt looks and reads the same.
 */
export function SecretField({
  label,
  id,
  value,
  onChange,
  onKeyDown,
  autoFocus,
  disabled,
  required,
  autoComplete = "off",
  hint,
  hintVariant,
  hintId,
  error,
  errorId,
  errorTestId,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  variant,
  className,
  inputClassName,
  "data-testid": dataTestId,
  fieldTestId,
  labelTestId,
}: SecretFieldProps): React.ReactElement {
  const generatedId = useId();
  const inputId = id ?? `secret-field-${generatedId}`;
  return (
    <Field
      label={label}
      htmlFor={inputId}
      hint={hint}
      hintVariant={hintVariant}
      hintId={hintId}
      error={error}
      errorId={errorId}
      errorTestId={errorTestId}
      variant={variant}
      required={required}
      className={className}
      labelTestId={labelTestId}
      data-testid={fieldTestId}
    >
      <PasswordInput
        id={inputId}
        className={inputClassName}
        value={value}
        onChange={onChange}
        onKeyDown={onKeyDown}
        autoFocus={autoFocus}
        disabled={disabled}
        required={required}
        autoComplete={autoComplete}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        data-testid={dataTestId}
      />
    </Field>
  );
}
