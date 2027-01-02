import { useState, useCallback, useId } from "react";
import { LockOpen } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  Modal,
  Button,
  Callout,
  SecretField,
  Disclosure,
  OffReasonNote,
  Tooltip,
  TruncatedText,
} from "@/components/ui";
import "./PasswordPrompt.css";
import { isImeComposing } from "@/utils/imeComposition";
import { t, tf } from "@/i18n/catalog";
import { openCredentialStorageSetup } from "@/components/CredentialStorage/openCredentialStorageSetup";
import { SaveSecretRow, useSaveSecretRowState } from "./SaveSecretRow";
import { PromptConnectionLine, PromptNotice, PromptQueueLine } from "./PromptContext";
import { isUnencryptedTransport } from "@/utils/unencryptedSession";
import { countOf } from "@/utils/joinWords";
import type { PasswordPromptKind } from "@/store/slices/passwordPromptSlice";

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
 * line's host does (#6392). A passphrase prompt's key file name carries its full
 * path in the shared tooltip, never a native title (#9896).
 */
function DescriptionText({
  description,
  target,
  keyName,
  keyPath,
}: {
  description: string;
  target: string;
  /** The key's file name, named in the description of a passphrase prompt. */
  keyName?: string;
  /** The key's full path, in the shared tooltip on its name (#5838, #9896). */
  keyPath?: string | null;
}) {
  const keyAt = keyName && keyPath ? description.indexOf(keyName) : -1;
  if (keyName && keyPath && keyAt >= 0) {
    return (
      <>
        <DescriptionText description={description.slice(0, keyAt)} target={target} />
        <Tooltip content={keyPath}>
          <span
            className="password-prompt__key"
            data-key-path={keyPath}
            data-testid="password-prompt-key"
          >
            {keyName}
          </span>
        </Tooltip>
        <DescriptionText description={description.slice(keyAt + keyName.length)} target={target} />
      </>
    );
  }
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
  const noticeAction = useAppStore((s) => s.passwordPromptNoticeAction);
  const kind = useAppStore((s) => s.passwordPromptKind);
  const submitPassword = useAppStore((s) => s.submitPassword);
  const dismissPasswordPrompt = useAppStore((s) => s.dismissPasswordPrompt);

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

  // Active store, no choice yet (#5187), or storage off by choice (#5186):
  // the shared save row's three states (#8651).
  const saveRowState = useSaveSecretRowState(allowSave);
  const { showSave, saveable } = saveRowState;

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
  // Each line says one thing (#10237): the label says a saved secret exists,
  // the hint only when it is replaced.
  const emptyReason = isPassphrase
    ? t("passwordPrompt.emptyReason.passphrase")
    : t("passwordPrompt.emptyReason.password");
  const saveLabel = savedRejected
    ? t(isPassphrase ? "passwordPrompt.replace.passphrase" : "passwordPrompt.replace.password")
    : t(isPassphrase ? "passwordPrompt.save.passphrase" : "passwordPrompt.save.password");
  const saveHint = savedRejected
    ? t(
        isPassphrase
          ? "passwordPrompt.replace.passphraseHint"
          : "passwordPrompt.replace.passwordHint"
      )
    : t("passwordPrompt.save.hint");

  const [password, setPassword] = useState("");
  // The box starts as the connection's own Save choice (#6963).
  const initialSave = showSave && saveDefault;
  const [savePassword, setSavePassword] = useState(initialSave);
  const [shownRequestId, setShownRequestId] = useState<number | null>(null);
  const [shownShowSave, setShownShowSave] = useState(showSave);
  // An empty Connect or Enter was tried: only then does the footer say why
  // Connect is off (#10237). At rest the description already asks for it.
  const [triedEmpty, setTriedEmpty] = useState(false);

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
      setTriedEmpty(false);
    }
  } else if (showSave !== shownShowSave) {
    setShownShowSave(showSave);
    setSavePassword(initialSave);
  }

  // An empty field never submits (#9018), the same as Unlock and sudo: a
  // terminal would spend a server auth attempt on it, an agent would read it
  // as a cancel. Connect is off and Enter does nothing until it is typed; the
  // footer says why (#9319), a line rather than a hover-only tooltip, once an
  // empty submit was tried (#10237). Before that the line stays hidden but is
  // still Connect's description for assistive tech.
  const empty = password === "";
  const connectReasonId = useId();
  const handleSubmit = useCallback(() => {
    if (password === "") {
      setTriedEmpty(true);
      return;
    }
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
          <OffReasonNote
            reasons={[
              empty &&
                triedEmpty && {
                  id: connectReasonId,
                  text: emptyReason,
                  testId: "password-prompt-connect-reason",
                },
            ]}
          />
          {empty && !triedEmpty && (
            <span id={connectReasonId} hidden>
              {emptyReason}
            </span>
          )}
          <Button
            variant="secondary"
            onClick={dismissPasswordPrompt}
            data-testid="password-prompt-cancel"
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            // An off button runs no onClick: note the empty try here.
            onClickCapture={empty ? () => setTriedEmpty(true) : undefined}
            disabledReasonId={empty ? connectReasonId : undefined}
            data-testid="password-prompt-connect"
          >
            Connect
          </Button>
        </>
      }
    >
      {/* Spacing container (#4710): separate blocks so the input's focus ring
          never overlaps the description above it. */}
      <div className="password-prompt__body" data-testid="password-prompt-body">
        {label && <PromptConnectionLine name={label} testId="password-prompt-connection" />}
        {notice && (
          <PromptNotice
            text={notice}
            testId="password-prompt-notice"
            action={
              noticeAction
                ? {
                    label: noticeAction.label,
                    // The fix opens behind the dialog: close it first (the
                    // connect is canceled), as "Turn on saving…" does (#9754).
                    onClick: () => {
                      dismissPasswordPrompt();
                      noticeAction.onSelect();
                    },
                    testId: noticeAction.testId
                      ? `password-prompt-notice-action-${noticeAction.testId}`
                      : "password-prompt-notice-action",
                  }
                : undefined
            }
          />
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
        <p className="password-prompt__description" data-testid="password-prompt-description">
          <DescriptionText
            description={description}
            target={target}
            keyName={isPassphrase ? keyName : undefined}
            keyPath={keyPath}
          />
        </p>
        {unencrypted && (
          <Callout
            tone="warning"
            icon={<LockOpen aria-hidden />}
            data-testid="password-prompt-unencrypted"
          >
            {t("passwordPrompt.unencrypted")}
          </Callout>
        )}
        {waiting > 0 && <PromptQueueLine text={waitingText} testId="password-prompt-queue" />}
        <SecretField
          label={inputLabel}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={handleKeyDown}
          autoFocus
          data-testid="password-prompt-input"
          fieldTestId="password-prompt-field"
        />
        <SaveSecretRow
          state={saveRowState}
          checked={savePassword}
          onCheckedChange={setSavePassword}
          secretNoun={secretNoun}
          label={saveLabel}
          hint={saveHint}
          onTurnOnSaving={() => {
            dismissPasswordPrompt();
            openCredentialStorageSetup();
          }}
          testIdPrefix="password-prompt"
        />
      </div>
    </Modal>
  );
}
