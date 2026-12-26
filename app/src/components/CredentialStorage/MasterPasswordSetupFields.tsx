import { MIN_MASTER_PASSWORD_LENGTH } from "@/utils/masterPasswordValidation";
import { MASTER_PASSWORD_NOT_RECOVERABLE_TEXT } from "@/utils/credentialStorageCopy";
import { NewSecretFields } from "./NewSecretFields";

interface MasterPasswordSetupFieldsProps {
  password: string;
  confirm: string;
  onPasswordChange: (value: string) => void;
  onConfirmChange: (value: string) => void;
  /** Inline validation or setup error, shown under the inputs. */
  error?: string;
  /** Class applied to each input (the host's input style). */
  inputClassName: string;
  /** Prefix of the inputs' test ids: `<prefix>-input` / `<prefix>-confirm-input`. */
  testIdPrefix?: string;
  /** One live checklist under the second field instead of the hint and mismatch line (#5825). */
  checklist?: boolean;
  /** Focus the new password (default). Off where another field comes first. */
  autoFocus?: boolean;
}

/**
 * A new master password: the shared {@link NewSecretFields} with the master
 * password's noun, its 8-character minimum, the shared strength meter (#9317)
 * and the warning that a forgotten
 * master password cannot be recovered (#5560). Used by the first-use storage
 * chooser and by Settings ▸ Passwords to set up and to change it (#5187,
 * #8645), so all three ask for it the same way.
 */
export function MasterPasswordSetupFields({
  password,
  confirm,
  onPasswordChange,
  onConfirmChange,
  error,
  inputClassName,
  testIdPrefix = "master-password",
  checklist = false,
  autoFocus = true,
}: MasterPasswordSetupFieldsProps) {
  return (
    <NewSecretFields
      secret={password}
      confirm={confirm}
      onSecretChange={onPasswordChange}
      onConfirmChange={onConfirmChange}
      kind="password"
      noun="master password"
      min={MIN_MASTER_PASSWORD_LENGTH}
      strength
      warning={MASTER_PASSWORD_NOT_RECOVERABLE_TEXT}
      checklist={checklist}
      error={error}
      autoFocus={autoFocus}
      inputClassName={inputClassName}
      testIdPrefix={testIdPrefix}
    />
  );
}
