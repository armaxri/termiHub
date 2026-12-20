import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Input } from "@/components/ui/Input";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./PasswordInput.css";

interface PasswordInputProps {
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  id?: string;
  disabled?: boolean;
  /** Sets `aria-required` on the input (no native validation bubble). */
  required?: boolean;
  /** Autofill hint for the input (`off`, `current-password`, `new-password`). */
  autoComplete?: string;
  /** Accessible name for the input when no visible <label> is associated. */
  "aria-label"?: string;
  /** Space-separated ids of elements describing this input (e.g. an error message). */
  "aria-describedby"?: string;
  /**
   * Marks the input invalid when validation fails: `aria-invalid` for assistive
   * tech plus the shared red error border (#5629).
   */
  "aria-invalid"?: boolean;
  "data-testid"?: string;
}

/**
 * Password input with a visibility toggle button and a Caps Lock warning.
 * Drop-in replacement for `<input type="password">`.
 *
 * The Caps Lock indicator (#1360) is detected from `getModifierState("CapsLock")`
 * on key events and cleared on blur. It is announced via an assertive live region
 * so screen-reader users are told when an inadvertent Caps Lock is likely behind a
 * rejected password (a common cause of "Incorrect master password" / failed
 * SSH connects). Because this lives in the shared component, the warning appears
 * everywhere passwords are entered — unlock, connect, and change-password flows.
 */
export function PasswordInput({
  value,
  onChange,
  onKeyDown,
  placeholder,
  autoFocus,
  className,
  id,
  disabled,
  required,
  autoComplete,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "data-testid": dataTestId,
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);

  const syncCapsLock = (e: React.KeyboardEvent<HTMLInputElement>) => {
    setCapsLockOn(e.getModifierState("CapsLock"));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    syncCapsLock(e);
    onKeyDown?.(e);
  };

  return (
    <div className="password-input">
      <Input
        id={id}
        className={className}
        type={visible ? "text" : "password"}
        value={value}
        onChange={onChange}
        onKeyDown={handleKeyDown}
        onKeyUp={syncCapsLock}
        onBlur={() => setCapsLockOn(false)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={disabled}
        aria-required={required || undefined}
        autoComplete={autoComplete}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        error={ariaInvalid ?? false}
        data-testid={dataTestId}
      />
      <button
        type="button"
        className="password-input__toggle"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "Hide password" : "Show password"}
        title={visible ? "Hide password" : "Show password"}
        disabled={disabled}
      >
        {visible ? <EyeOff size={ICON_SIZE.sm} /> : <Eye size={ICON_SIZE.sm} />}
      </button>
      {capsLockOn && !disabled && (
        <p
          className="password-input__caps-warning"
          role="alert"
          aria-live="assertive"
          data-testid={dataTestId ? `${dataTestId}-caps-lock` : undefined}
        >
          <MEANING_ICONS.warning
            className={MEANING_TONE_CLASS.warning}
            size={ICON_SIZE.xs}
            aria-hidden="true"
          />
          <span>Caps Lock is on</span>
        </p>
      )}
    </div>
  );
}
