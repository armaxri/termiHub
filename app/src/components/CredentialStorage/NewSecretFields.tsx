import { useId, type ReactNode } from "react";
import { Check, Circle } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { InlineStatus, SecretField } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { tf } from "@/i18n/catalog";
import {
  confirmSecretLabel,
  newSecretLabel,
  newSecretRequirementHint,
  secretLength,
  secretMismatchText,
  showSecretMismatch,
  type SecretKind,
} from "@/utils/newSecretRules";
import { ratePassphrase } from "@/utils/passphraseStrength";
import "./CredentialStorageChooser.css";
import "@/components/Settings/CredentialVault.css";

/** Props for {@link NewSecretFields}. */
export interface NewSecretFieldsProps {
  secret: string;
  confirm: string;
  onSecretChange: (value: string) => void;
  onConfirmChange: (value: string) => void;
  /** Password or passphrase: picks the mismatch text. */
  kind: SecretKind;
  /** What the secret is called in the labels: "New <noun>" / "Confirm <noun>". */
  noun: string;
  /** The minimum length the host enforces; drives the live requirement hint. */
  min?: number;
  /** Rate the secret with the strength meter once it meets `min`. */
  strength?: boolean;
  /**
   * The secret may stay empty: the first label says "(optional)" and the
   * confirmation appears only once something is typed.
   */
  optional?: boolean;
  /** Hint under the empty first field, instead of the requirement hint. */
  emptyHint?: ReactNode;
  /** One-line warning callout above the fields (e.g. a lost master password is lost for good). */
  warning?: ReactNode;
  /**
   * Show one live checklist under the second field — enough characters,
   * secrets match — instead of the hint and the mismatch line (#5825). For a
   * host whose submit stays disabled until both are met.
   */
  checklist?: boolean;
  /**
   * An error about the secret itself (e.g. it equals the master password,
   * #8646), shown on the first field — the field it is about.
   */
  secretError?: string;
  /** Submit or setup error, shown under the fields (a repeat of the live mismatch is dropped). */
  error?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  /** Class applied to each input (the host's input style). */
  inputClassName?: string;
  /** Stem of the default test ids: `<prefix>-input`, `<prefix>-confirm-input`, … */
  testIdPrefix?: string;
  /** Test id overrides, for hosts whose ids predate the shared fields. */
  inputTestId?: string;
  confirmTestId?: string;
  fieldTestId?: string;
  confirmFieldTestId?: string;
  labelTestId?: string;
  confirmLabelTestId?: string;
  hintTestId?: string;
  strengthTestId?: string;
  mismatchTestId?: string;
  secretErrorTestId?: string;
  errorTestId?: string;
}

/**
 * The one "new secret + confirm" field set (#8645): every dialog that asks the
 * user to make up a password or passphrase and type it twice renders this, so
 * the task looks and behaves the same everywhere — the master password setup
 * and change, the encrypted export, the backup, a generated SSH key and a
 * shared credential.
 *
 * - one label pair: "New <noun>" / "Confirm <noun>";
 * - one live hint under the first field: what the minimum is, how far off a
 *   short secret is, then that it is met — or, with `strength`, the meter;
 * - one mismatch rule: live, once the confirmation stops being a prefix of
 *   the secret, with one wording from the catalog;
 * - an optional warning callout leading the fields (#5560);
 * - with `checklist`, the hard rules move to a live checklist, and the meter
 *   (with `strength`) stays under the first field (#9317).
 */
export function NewSecretFields({
  secret,
  confirm,
  onSecretChange,
  onConfirmChange,
  kind,
  noun,
  min = 0,
  strength = false,
  optional = false,
  emptyHint,
  warning,
  checklist = false,
  secretError,
  error,
  autoFocus = false,
  disabled,
  inputClassName,
  testIdPrefix = "new-secret",
  inputTestId = `${testIdPrefix}-input`,
  confirmTestId = `${testIdPrefix}-confirm-input`,
  fieldTestId = `${testIdPrefix}-field`,
  confirmFieldTestId = `${testIdPrefix}-confirm-field`,
  labelTestId,
  confirmLabelTestId,
  hintTestId = `${testIdPrefix}-hint`,
  strengthTestId = `${testIdPrefix}-strength`,
  mismatchTestId = `${testIdPrefix}-mismatch`,
  secretErrorTestId = `${testIdPrefix}-secret-error`,
  errorTestId = `${testIdPrefix}-error`,
}: NewSecretFieldsProps) {
  const baseId = useId();
  const secretId = `${baseId}-secret`;
  const confirmId = `${baseId}-confirm`;
  const hintId = `${baseId}-hint`;
  const checklistId = `${baseId}-checklist`;
  const mismatchText = secretMismatchText(kind);
  const mismatch = !checklist && showSecretMismatch(secret, confirm);
  // The live mismatch line already says it; do not repeat it as the submit error.
  const submitError = error && !((mismatch || checklist) && error === mismatchText) ? error : "";
  const showConfirm = !optional || secret.length > 0;
  const firstLabel = optional
    ? tf("newSecret.label.optional", { label: newSecretLabel(noun) })
    : newSecretLabel(noun);

  // The checklist carries the hard rules (length, match); with `strength` the
  // meter still rates the secret under the first field once it meets the
  // minimum (#9317). It is advice only and never blocks submit.
  const hint = checklist
    ? strength && secret && secretLength(secret) >= min
      ? strengthMeter({ secret, min, id: hintId, strengthTestId })
      : undefined
    : secretHint({ secret, min, strength, emptyHint, id: hintId, hintTestId, strengthTestId });

  return (
    <>
      {warning && (
        <p
          className="credential-storage-warning"
          role="note"
          data-testid={`${testIdPrefix}-warning`}
        >
          <MEANING_ICONS.warning
            size={ICON_SIZE.sm}
            className={`credential-storage-warning__icon ${MEANING_TONE_CLASS.warning}`}
            aria-hidden="true"
          />
          <span>{warning}</span>
        </p>
      )}
      <SecretField
        label={firstLabel}
        hint={hint}
        error={secretError || undefined}
        errorTestId={secretErrorTestId}
        fieldTestId={fieldTestId}
        labelTestId={labelTestId}
        id={secretId}
        inputClassName={inputClassName}
        value={secret}
        onChange={(e) => onSecretChange(e.target.value)}
        aria-describedby={
          checklist ? (hint ? `${hintId} ${checklistId}` : checklistId) : hint ? hintId : undefined
        }
        autoComplete="new-password"
        autoFocus={autoFocus}
        disabled={disabled}
        data-testid={inputTestId}
      />
      {showConfirm && (
        <SecretField
          label={confirmSecretLabel(noun)}
          error={mismatch ? mismatchText : undefined}
          errorTestId={mismatchTestId}
          fieldTestId={confirmFieldTestId}
          labelTestId={confirmLabelTestId}
          id={confirmId}
          inputClassName={inputClassName}
          value={confirm}
          onChange={(e) => onConfirmChange(e.target.value)}
          aria-describedby={checklist ? checklistId : undefined}
          autoComplete="new-password"
          disabled={disabled}
          data-testid={confirmTestId}
        />
      )}
      {checklist && (
        <ul
          id={checklistId}
          className="master-password-checklist"
          aria-label={`${newSecretLabel(noun)} requirements`}
          data-testid={`${testIdPrefix}-checklist`}
        >
          {min > 0 && (
            <ChecklistItem
              met={secretLength(secret) >= min}
              text={`At least ${min} characters`}
              testId={`${testIdPrefix}-checklist-length`}
            />
          )}
          <ChecklistItem
            met={secret.length > 0 && secret === confirm}
            text={kind === "passphrase" ? "Passphrases match" : "Passwords match"}
            testId={`${testIdPrefix}-checklist-match`}
          />
        </ul>
      )}
      {submitError && (
        <InlineStatus kind="error" role="alert" message={submitError} testId={errorTestId} />
      )}
    </>
  );
}

interface SecretHintProps {
  secret: string;
  min: number;
  strength: boolean;
  emptyHint?: ReactNode;
  id: string;
  hintTestId: string;
  strengthTestId: string;
}

/**
 * The live hint under the first field: the empty hint, the requirement hint
 * below the minimum, then the strength meter (or "meets the minimum").
 */
function secretHint({
  secret,
  min,
  strength,
  emptyHint,
  id,
  hintTestId,
  strengthTestId,
}: SecretHintProps): ReactNode {
  const requirement = min > 0 ? newSecretRequirementHint(secret, min) : null;
  if (!secret && emptyHint !== undefined) {
    return (
      <span id={id} data-testid={hintTestId}>
        {emptyHint}
      </span>
    );
  }
  if (secret && strength && (!requirement || requirement.met)) {
    return strengthMeter({ secret, min, id, strengthTestId });
  }
  if (!requirement) return undefined;
  return (
    <span id={id} data-testid={hintTestId} data-met={requirement.met || undefined}>
      {requirement.text}
    </span>
  );
}

/** The shared strength meter: one rating and its hint, announced politely. */
function strengthMeter({
  secret,
  min,
  id,
  strengthTestId,
}: {
  secret: string;
  min: number;
  id: string;
  strengthTestId: string;
}): ReactNode {
  const rating = ratePassphrase(secret, min);
  return (
    <span
      id={id}
      className={`credential-vault__strength credential-vault__strength--${rating.strength}`}
      data-testid={strengthTestId}
      data-strength={rating.strength}
      aria-live="polite"
    >
      {rating.hint}
    </span>
  );
}

/** One live requirement of {@link NewSecretFields}' checklist (#5825). */
function ChecklistItem({ met, text, testId }: { met: boolean; text: string; testId: string }) {
  const Icon = met ? Check : Circle;
  return (
    <li
      className="master-password-checklist__item"
      data-met={met || undefined}
      data-testid={testId}
    >
      <Icon size={ICON_SIZE.xs} className="master-password-checklist__icon" aria-hidden="true" />
      <span>{text}</span>
      <span className="sr-only">{met ? " (done)" : " (not yet)"}</span>
    </li>
  );
}
