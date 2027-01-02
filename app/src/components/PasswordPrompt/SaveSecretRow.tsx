import { useId } from "react";
import { useAppStore } from "@/store/appStore";
import { Checkbox } from "@/components/ui";
import "./PasswordPrompt.css";
import {
  CREDENTIAL_STORAGE_CHOOSE_HINT,
  TURN_ON_SAVING_LABEL,
  storageOffPromptText,
} from "@/utils/credentialStorageCopy";
import { credentialStorageNeedsChoice } from "@/utils/credentialStorageChoice";
import { t } from "@/i18n/catalog";

/** Which of the three save-row states a secret prompt shows (#8651). */
export interface SaveSecretRowState {
  /** A store is active (unlocked or locked): the box is live. */
  showSave: boolean;
  /** No storage choice yet: the box is live; saving asks where to store first. */
  showChoose: boolean;
  /** Storage off by choice: a line says so, with a way to turn saving on. */
  showStorageOff: boolean;
  /** Whether a ticked box can save at all (`showSave || showChoose`). */
  saveable: boolean;
}

/**
 * The save-row state every secret prompt derives from the credential store
 * (#5187, #5186, #8651). A locked store counts as active: the box stays live
 * and the save path asks to unlock, so a user who keeps the store locked still
 * learns that the secret can be saved. `allowSave: false` hides the row.
 */
export function useSaveSecretRowState(allowSave = true): SaveSecretRowState {
  const status = useAppStore((s) => s.credentialStoreStatus);
  const showSave = status != null && status.mode !== "none" && allowSave;
  const showChoose = credentialStorageNeedsChoice(status) && allowSave;
  const showStorageOff = status?.mode === "none" && allowSave && !showChoose;
  return { showSave, showChoose, showStorageOff, saveable: showSave || showChoose };
}

/**
 * The Save box's label and hint for a connect secret (#10245; same look = same
 * implementation): the connect prompt and the terminal re-entry overlay both
 * read them here. `replacing` means a saved secret exists and the box replaces
 * it; the label says that, so the hint says only when (#10237).
 */
export function saveSecretCopy(
  secretNoun: "password" | "passphrase",
  replacing: boolean
): { label: string; hint: string } {
  const passphrase = secretNoun === "passphrase";
  if (replacing) {
    return passphrase
      ? {
          label: t("passwordPrompt.replace.passphrase"),
          hint: t("passwordPrompt.replace.passphraseHint"),
        }
      : {
          label: t("passwordPrompt.replace.password"),
          hint: t("passwordPrompt.replace.passwordHint"),
        };
  }
  return {
    label: passphrase ? t("passwordPrompt.save.passphrase") : t("passwordPrompt.save.password"),
    hint: t("passwordPrompt.save.hint"),
  };
}

export interface SaveSecretRowProps {
  /** From {@link useSaveSecretRowState}. */
  state: SaveSecretRowState;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** What is saved, for the storage-off line. */
  secretNoun: "password" | "passphrase";
  /** Box label, e.g. "Save password". */
  label: string;
  /** Hint under a live box with an active store, e.g. when the save happens. */
  hint: string;
  /** The storage-off link: close the prompt and open the storage setting. */
  onTurnOnSaving: () => void;
  disabled?: boolean;
  /** Test-id prefix, e.g. `password-prompt` → `password-prompt-save-checkbox`. */
  testIdPrefix: string;
}

/**
 * The one "Save password" row for secret prompts (#8651; same look = same
 * implementation): a checkbox with its hint while a store is active or not yet
 * chosen, and a "Passwords aren't saved. Turn on saving…" line while storage is
 * off by choice. The connect prompt and the sudo prompt both render this.
 */
export function SaveSecretRow({
  state,
  checked,
  onCheckedChange,
  secretNoun,
  label,
  hint,
  onTurnOnSaving,
  disabled,
  testIdPrefix,
}: SaveSecretRowProps) {
  const hintId = useId();
  const { showSave, showChoose, showStorageOff, saveable } = state;
  return (
    <>
      {saveable && (
        <label className="password-prompt__save-label" data-testid={`${testIdPrefix}-save-label`}>
          <Checkbox
            checked={checked}
            onCheckedChange={onCheckedChange}
            disabled={disabled}
            aria-label={label}
            aria-describedby={hintId}
            data-testid={`${testIdPrefix}-save-checkbox`}
          />
          <span>{label}</span>
        </label>
      )}
      {showSave && (
        <p
          id={hintId}
          className="password-prompt__save-hint"
          data-testid={`${testIdPrefix}-save-hint`}
        >
          {hint}
        </p>
      )}
      {showChoose && (
        <p
          id={hintId}
          className="password-prompt__save-hint"
          data-testid={`${testIdPrefix}-save-choose-hint`}
        >
          {CREDENTIAL_STORAGE_CHOOSE_HINT}
        </p>
      )}
      {showStorageOff && (
        <p className="password-prompt__storage-off" data-testid={`${testIdPrefix}-storage-off`}>
          {storageOffPromptText(secretNoun)}{" "}
          <button
            type="button"
            className="password-prompt__link"
            onClick={onTurnOnSaving}
            data-testid={`${testIdPrefix}-enable-storage`}
          >
            {TURN_ON_SAVING_LABEL}
          </button>
        </p>
      )}
    </>
  );
}
