import { useState, useCallback, useId } from "react";
import { LockOpen } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { Modal, Button, Checkbox, SecretField, Disclosure, TruncatedText } from "@/components/ui";
import "./PasswordPrompt.css";
import { isImeComposing } from "@/utils/imeComposition";
import { t, tf } from "@/i18n/catalog";
import { openCredentialStorageSetup } from "@/components/CredentialStorage/openCredentialStorageSetup";
import {
  CREDENTIAL_STORAGE_CHOOSE_HINT,
  TURN_ON_SAVING_LABEL,
  storageOffPromptText,
} from "@/utils/credentialStorageCopy";
import { credentialStorageNeedsChoice } from "@/utils/credentialStorageChoice";
import { isUnencryptedTransport } from "@/utils/unencryptedSession";
import { countOf } from "@/utils/joinWords";
import type { PasswordPromptKind } from "@/store/slices/passwordPromptSlice";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * "1 more password prompt waiting", "2 more passphrase prompts waiting", or
 * "3 more prompts waiting" when they ask for different secrets (#8469): the
 * line names what the waiting prompts ask for, never a password for a
 * passphrase.
 */
export function waitingPromptsText(count: number, kinds: readonly PasswordPromptKind[]): string {
  const kind = kinds.length > 0 && kinds.every((k) => k === kinds[0]) ? kinds[0] : undefined;
  const word =
    kind === "key_passphrase"
      ? "passphrase prompt"
      : kind === "password"
        ? "password prompt"
        : "prompt";
  return `${countOf(count, `more ${word}`, `more ${word}s`)} waiting`;
}

/**
 * The prompt's description with its `user@host` kept on one line (#8469): a
 * host never breaks at its hyphen (`deploy@prod-` / `db.example.com`). Too
 * long for the line, it ends in "…" and the whole is in a tooltip, as a reason
 * line's host does (#6392).
 */
function DescriptionText({ description, target }: { description: string; target: string }) {
  const at = description.indexOf(target);
  if (at < 0) return <>{description}</>;
  return (
    <>
      {description.slice(0, at)}
      <TruncatedText className="ui-token-host" data-testid="password-prompt-target">
        {target}
      </TruncatedText>
      {description.slice(at + target.length)}
    </>
  );
}

/**
 * Global dialog that prompts the user for an SSH password at connect time.
 *
 * When a credential store is configured (any mode other than "none"), a
 * "Save password" checkbox is shown so the user can persist the credential
 * for future connections without having to re-enter it. A caller that never
 * persists the secret (Test Connection, #3316) opts out via
 * `requestPassword(..., { allowSave: false })`, which hides the checkbox.
 *
 * Before any storage choice exists (#5187) the box is live but unticked.
 * Ticking it only ticks it (#5867): the one-time storage chooser never opens
 * over this prompt mid-connect. The save path asks where to keep the secret
 * once the connect has succeeded (`saveAfterStorageChoice`). With credential
 * storage off by choice (#5186, #5838) one line says so — "Passwords aren't
 * saved. Turn on saving…" — and the link closes the prompt (the connect is
 * cancelled) and opens the storage setting, so saving stays discoverable.
 *
 * Saving happens only after the connect succeeds (#5156): a ticked box asks the
 * caller to persist the secret once the session is established, so a typo is
 * never saved. When the connection's saved secret was just rejected
 * (`savedRejected`), the saved secret is kept and the box reads "Replace saved
 * password" instead — ticked, a new secret replaces it once it connects;
 * unticked, the typed one is used for this connect only.
 *
 * Concurrent requests queue (#4312): the dialog shows the oldest one, names
 * the connection it is for, says how many more are waiting, and resets its
 * fields when it advances to the next request.
 *
 * The title follows the connection's transport (#5617): "Telnet password",
 * "SSH password", "SSH key passphrase" — never "SSH" for a telnet password,
 * which travels unencrypted. The connection name sits on its own truncating
 * line rather than in the title, and a key passphrase prompt names its key.
 * A schema field secret is titled after its own field (#5656): "Proxy
 * password", "Jump host password" — never the connection's "SSH password".
 * A telnet login password adds "Telnet sends this password unencrypted."
 * (#5749), and its description says termiHub answers the server's login
 * prompt, so the user does not type it again in the terminal (#5838).
 *
 * A key passphrase prompt names the key by its file name, with the full path
 * in a tooltip (#5838): a long absolute path no longer wraps over three lines
 * above the field.
 */
/** The file name of a key path (either separator), or `""` for none. */
function keyFileName(keyPath: string | null | undefined): string {
  const trimmed = (keyPath ?? "").trim();
  if (!trimmed) return "";
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

export function PasswordPrompt() {
  const open = useAppStore((s) => s.passwordPromptOpen);
  const host = useAppStore((s) => s.passwordPromptHost);
  const username = useAppStore((s) => s.passwordPromptUsername);
  const notice = useAppStore((s) => s.passwordPromptNotice);
  const noticeDetails = useAppStore((s) => s.passwordPromptNoticeDetails);
  const kind = useAppStore((s) => s.passwordPromptKind);
  const submitPassword = useAppStore((s) => s.submitPassword);
  const dismissPasswordPrompt = useAppStore((s) => s.dismissPasswordPrompt);
  const credentialStoreStatus = useAppStore((s) => s.credentialStoreStatus);

  const allowSave = useAppStore((s) => s.passwordPromptAllowSave);
  const saveDefault = useAppStore((s) => s.passwordPromptSaveDefault);
  const label = useAppStore((s) => s.passwordPromptLabel);
  const transport = useAppStore((s) => s.passwordPromptTransport);
  const secretLabel = useAppStore((s) => s.passwordPromptSecretLabel);
  const keyPath = useAppStore((s) => s.passwordPromptKeyPath);
  const savedRejected = useAppStore((s) => s.passwordPromptSavedRejected);
  const requestId = useAppStore((s) => s.passwordPromptQueue[0]?.id ?? null);
  const waiting = useAppStore((s) => Math.max(0, s.passwordPromptQueue.length - 1));
  // What the prompts behind this one ask for (#8469): their own word, or a
  // neutral "prompt" when the queue mixes passwords and passphrases.
  const waitingKinds = useAppStore((s) =>
    s.passwordPromptQueue
      .slice(1)
      .map((p) => p.kind)
      .join(",")
  );

  const storeActive = credentialStoreStatus != null && credentialStoreStatus.mode !== "none";
  const showSave = storeActive && allowSave;
  // No storage choice yet (#5187): the save box is live, and ticking it asks
  // where to keep passwords first.
  const showChoose = credentialStorageNeedsChoice(credentialStoreStatus) && allowSave;
  // Storage off by choice (#5186): show the save row disabled with a way to
  // enable storage, so the user can discover that saving exists.
  const showStorageOff = credentialStoreStatus?.mode === "none" && allowSave && !showChoose;

  // A key passphrase unlocks a private key file — it is not the remote account
  // password, so label the prompt accordingly.
  const isPassphrase = kind === "key_passphrase";
  // No transport given: every such caller prompts for an SSH login.
  const transportName = transport || "SSH";
  // A schema field secret (a proxy password, a jump host's password) names
  // itself (#5656): it is not the connection's own login password.
  const secretName =
    secretLabel || tf("passwordPrompt.title.password", { transport: transportName });
  // A telnet login password travels in clear text (#5749); a schema field
  // secret (a proxy password) is not the telnet login, so it is not flagged.
  const unencrypted = !isPassphrase && !secretLabel && isUnencryptedTransport(transport);
  const title = isPassphrase ? t("passwordPrompt.title.keyPassphrase") : secretName;
  const waitingText = waitingPromptsText(
    waiting,
    waitingKinds ? (waitingKinds.split(",") as PasswordPromptKind[]) : []
  );
  const target = `${username}@${host}`;
  const keyName = keyFileName(keyPath);
  const description = isPassphrase
    ? keyName
      ? tf("passwordPrompt.description.keyPassphraseWithPath", { keyName, target })
      : tf("passwordPrompt.description.keyPassphrase", { target })
    : unencrypted
      ? tf("passwordPrompt.description.telnet", { target })
      : tf("passwordPrompt.description.password", { target });
  const inputLabel = isPassphrase
    ? t("passwordPrompt.input.keyPassphrase")
    : secretLabel || tf("passwordPrompt.input.password", { transport: transportName });
  const secretNoun = isPassphrase ? "passphrase" : "password";
  const saveLabel = savedRejected ? `Replace saved ${secretNoun}` : `Save ${secretNoun}`;
  const saveHint = savedRejected
    ? `The saved ${secretNoun} is kept. Ticked, it is replaced once this one connects.`
    : `Saved once the connection succeeds.`;

  const saveHintId = useId();
  const [password, setPassword] = useState("");
  // The box starts as the connection's own Save choice (#6963).
  const initialSave = showSave && saveDefault;
  const [savePassword, setSavePassword] = useState(initialSave);
  const [shownRequestId, setShownRequestId] = useState<number | null>(null);
  const [shownShowSave, setShownShowSave] = useState(showSave);
  // A live box: an active store, or none chosen yet (asked after connecting, #5867).
  const saveable = showSave || showChoose;

  // Reset the fields whenever a new request is shown (the dialog opening, or
  // the queue advancing to the next request, #4312), and default "save" to
  // the request's own default (#6963) when a store is active. This runs while rendering, not in an effect: an
  // effect runs after the input is already on screen, so a password typed in
  // that gap was wiped and an empty one submitted and saved (#4995). A store
  // that turns active or inactive while the prompt is open only updates the
  // "save" default; it never clears what was typed.
  if (requestId !== shownRequestId) {
    setShownRequestId(requestId);
    setShownShowSave(showSave);
    if (requestId !== null) {
      setPassword("");
      setSavePassword(initialSave);
    }
  } else if (showSave !== shownShowSave) {
    setShownShowSave(showSave);
    setSavePassword(initialSave);
  }

  const handleSubmit = useCallback(() => {
    submitPassword(password, saveable && savePassword);
  }, [password, saveable, savePassword, submitPassword]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Enter") handleSubmit();
    },
    [handleSubmit]
  );

  return (
    <Modal
      open={open}
      onOpenChange={(v) => {
        if (!v) dismissPasswordPrompt();
      }}
      title={<span data-testid="password-prompt-title">{title}</span>}
      footer={
        <>
          <Button
            variant="secondary"
            onClick={dismissPasswordPrompt}
            data-testid="password-prompt-cancel"
          >
            Cancel
          </Button>
          <Button variant="primary" onClick={handleSubmit} data-testid="password-prompt-connect">
            Connect
          </Button>
        </>
      }
    >
      {/* Spacing container (#4710): separate blocks so the input's focus ring
          never overlaps the description above it. */}
      <div className="password-prompt__body" data-testid="password-prompt-body">
        {label && (
          <p
            className="password-prompt__connection"
            title={label}
            data-testid="password-prompt-connection"
          >
            {tf("passwordPrompt.connection", { name: label })}
          </p>
        )}
        {notice && (
          <p className="password-prompt__notice" role="alert" data-testid="password-prompt-notice">
            {notice}
          </p>
        )}
        {/* The store's technical reason stays out of the notice's sentence (#7183). */}
        {notice && noticeDetails && (
          <Disclosure
            className="password-prompt__notice-details"
            data-testid="password-prompt-notice-details"
            summary={t("connection.details.show")}
          >
            <code className="password-prompt__notice-details-text">{noticeDetails}</code>
          </Disclosure>
        )}
        <p
          className="password-prompt__description"
          title={isPassphrase && keyName ? keyPath : undefined}
          data-testid="password-prompt-description"
        >
          <DescriptionText description={description} target={target} />
        </p>
        {unencrypted && (
          <p className="password-prompt__unencrypted" data-testid="password-prompt-unencrypted">
            <LockOpen
              size={ICON_SIZE.sm}
              aria-hidden
              className="password-prompt__unencrypted-icon"
            />
            {t("passwordPrompt.unencrypted")}
          </p>
        )}
        {waiting > 0 && (
          <p className="password-prompt__queue" data-testid="password-prompt-queue">
            {waitingText}
          </p>
        )}
        <SecretField
          label={inputLabel}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={handleKeyDown}
          autoFocus
          data-testid="password-prompt-input"
          fieldTestId="password-prompt-field"
        />
        {saveable && (
          <label className="password-prompt__save-label" data-testid="password-prompt-save-label">
            <Checkbox
              checked={savePassword}
              onCheckedChange={setSavePassword}
              aria-label={saveLabel}
              aria-describedby={saveHintId}
              data-testid="password-prompt-save-checkbox"
            />
            <span>{saveLabel}</span>
          </label>
        )}
        {showSave && (
          <p
            id={saveHintId}
            className="password-prompt__save-hint"
            data-testid="password-prompt-save-hint"
          >
            {saveHint}
          </p>
        )}
        {showChoose && (
          <p
            id={saveHintId}
            className="password-prompt__save-hint"
            data-testid="password-prompt-save-choose-hint"
          >
            {CREDENTIAL_STORAGE_CHOOSE_HINT}
          </p>
        )}
        {showStorageOff && (
          <p className="password-prompt__storage-off" data-testid="password-prompt-storage-off">
            {storageOffPromptText(secretNoun)}{" "}
            <button
              type="button"
              className="password-prompt__link"
              onClick={() => {
                dismissPasswordPrompt();
                openCredentialStorageSetup();
              }}
              data-testid="password-prompt-enable-storage"
            >
              {TURN_ON_SAVING_LABEL}
            </button>
          </p>
        )}
      </div>
    </Modal>
  );
}
