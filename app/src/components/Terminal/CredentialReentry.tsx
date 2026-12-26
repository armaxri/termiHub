import { useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { useAppStore } from "@/store/appStore";
import { Button, Field, Input, SecretField } from "@/components/ui";
import { toastReentrySaveFailed } from "@/utils/credentialSaveFailure";
import { KeyPathInput } from "@/components/Settings/KeyPathInput";
import { t, tf } from "@/i18n/catalog";
import {
  credentialReentryTarget,
  reconnectWithReenteredCredentials,
  type CredentialReentryInput,
  type CredentialReentryTarget,
} from "@/utils/credentialReentry";
import { SaveSecretRow, useSaveSecretRowState } from "@/components/PasswordPrompt/SaveSecretRow";
import { openCredentialStorageSetup } from "@/components/CredentialStorage/openCredentialStorageSetup";
import { CopyPublicKeyAction } from "./CopyPublicKeyAction";
import "./CredentialReentry.css";

/**
 * Reconnect with the entered credential; resolves `false` when a requested
 * save cannot happen (the reconnect still runs).
 */
export type CredentialReentrySubmit = (
  target: CredentialReentryTarget,
  input: CredentialReentryInput
) => Promise<boolean>;

interface CredentialReentryProps {
  /** The tab whose connection the server rejected. */
  tabId: string;
  /**
   * The re-entry target, for a tab whose connection is not a terminal one
   * (VNC/RDP, FTP, #5377). Omitted: derived from the tab's terminal config.
   */
  target?: CredentialReentryTarget | null;
  /**
   * How to reconnect with the entered credential. Omitted: a terminal tab's
   * fresh shell ({@link reconnectWithReenteredCredentials}).
   */
  onSubmit?: CredentialReentrySubmit;
  /**
   * Make "Update credentials" the screen's primary action (#6481): the filled
   * button the overlay focuses, so Enter opens the form instead of retrying
   * the rejected credentials.
   */
  primary?: boolean;
  /**
   * Offer "Copy public key" under a local key file (#7075). Default `true`;
   * a screen that already shows one beside its hint passes `false`.
   */
  copyPublicKey?: boolean;
}

interface CredentialReentryFormProps {
  tabId: string;
  target: CredentialReentryTarget;
  onCancel: () => void;
  onSubmit?: CredentialReentrySubmit;
  copyPublicKey: boolean;
}

/**
 * The expanded re-entry form: the secret the tab's auth method needs (password,
 * or key file + passphrase) — for RDP also the user name and domain (#6933) —
 * the connect-time prompt's shared "Save" row (#9016), and Reconnect / Cancel.
 * Submitting reconnects the tab with the new credential.
 *
 * The save row is the connect prompt's {@link SaveSecretRow} (same look = same
 * implementation): live while a store is active or not chosen yet, a "…
 * aren't saved. Turn on saving…" line while storage is off by choice. A tick
 * with no store chosen only ticks; where to store is asked once the reconnect
 * has succeeded, never over the failed tab (#5867).
 */
function CredentialReentryForm({
  tabId,
  target,
  onCancel,
  onSubmit,
  copyPublicKey,
}: CredentialReentryFormProps) {
  const [secret, setSecret] = useState("");
  const [keyPath, setKeyPath] = useState(target.keyPath);
  // RDP (#6933): the user name and domain, prefilled with the current values.
  const [username, setUsername] = useState(target.username);
  const [domain, setDomain] = useState(target.identity?.domain ?? "");
  const hasIdentity = target.identity !== undefined;
  // No per-connection entry to write (unsaved tab, agent-hosted, shared
  // credential): no save row at all.
  const saveRowState = useSaveSecretRowState(target.credentialId !== null);
  const { showSave, saveable } = saveRowState;
  // The box starts as the connection's own Save choice once a store is
  // active; before any storage choice it starts unticked, as the prompt's does.
  const [save, setSave] = useState(showSave && target.saveDefault);
  const baseId = useId();
  const isKey = target.authMethod === "key";

  // Driven by the submit Button's async lifecycle (click or Enter), so the
  // button shows a pending state while the store is unlocked for a save.
  const handleSubmit = useCallback(async () => {
    const input: CredentialReentryInput = {
      secret,
      keyPath: isKey ? keyPath : undefined,
      // A store not chosen yet is asked for after the reconnect (#5867).
      save: saveable && save,
      ...(hasIdentity ? { username, domain } : {}),
    };
    const saved = onSubmit
      ? await onSubmit(target, input)
      : await reconnectWithReenteredCredentials(tabId, target, input);
    // The store stayed locked, so the credential was not saved (#6964).
    if (!saved) toastReentrySaveFailed(t("credentialReentry.saveFailed.locked"));
  }, [
    tabId,
    target,
    secret,
    isKey,
    keyPath,
    saveable,
    save,
    hasIdentity,
    username,
    domain,
    onSubmit,
  ]);

  const secretLabel = isKey
    ? t("credentialReentry.passphrase.label")
    : t("credentialReentry.password.label");
  const secretNoun = isKey ? "passphrase" : "password";
  // A connection that saves its secret had the rejected one saved: the box
  // replaces it, as the connect prompt's "Replace saved password" does.
  const replacing = showSave && target.saveDefault;
  const saveLabel = replacing
    ? isKey
      ? t("credentialReentry.replace.passphrase")
      : t("credentialReentry.replace.password")
    : isKey
      ? t("credentialReentry.save.passphrase")
      : t("credentialReentry.save.password");
  const saveHint = replacing
    ? isKey
      ? t("credentialReentry.replace.passphraseHint")
      : t("credentialReentry.replace.passwordHint")
    : t("credentialReentry.save.hint");

  return (
    <form className="credential-reentry" data-testid="terminal-credential-reentry-form">
      {target.host && (
        <p className="credential-reentry__target">
          {tf("credentialReentry.target", {
            // With the user name in its own field (RDP), name the host only.
            target:
              target.username && !hasIdentity ? `${target.username}@${target.host}` : target.host,
          })}
        </p>
      )}
      {hasIdentity && (
        <>
          <Field label={t("credentialReentry.username.label")} htmlFor={`${baseId}-username`}>
            <Input
              id={`${baseId}-username`}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              spellCheck={false}
              data-testid="terminal-credential-reentry-username"
            />
          </Field>
          <Field
            label={t("credentialReentry.domain.label")}
            htmlFor={`${baseId}-domain`}
            hint={
              target.credentialId !== null
                ? t("credentialReentry.domain.hintSaved")
                : t("credentialReentry.domain.hint")
            }
          >
            <Input
              id={`${baseId}-domain`}
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              spellCheck={false}
              data-testid="terminal-credential-reentry-domain"
            />
          </Field>
        </>
      )}
      {isKey && (
        <Field
          label={t("credentialReentry.keyPath.label")}
          htmlFor={`${baseId}-key`}
          hint={target.agentHosted ? t("credentialReentry.keyPath.agentHint") : undefined}
        >
          {target.agentHosted ? (
            // The key lives on the agent host: a plain path, no local picker.
            <Input
              id={`${baseId}-key`}
              value={keyPath}
              onChange={(e) => setKeyPath(e.target.value)}
              data-testid="terminal-credential-reentry-key-path-input"
            />
          ) : (
            <KeyPathInput
              id={`${baseId}-key`}
              value={keyPath}
              onChange={setKeyPath}
              testIdPrefix="terminal-credential-reentry"
            />
          )}
        </Field>
      )}
      {copyPublicKey && isKey && !target.agentHosted && (
        // The key may be right but not on the server yet (#7075).
        <CopyPublicKeyAction keyPath={keyPath} testIdPrefix="terminal-credential-reentry" />
      )}
      <SecretField
        label={secretLabel}
        hint={isKey ? t("credentialReentry.passphrase.hint") : undefined}
        id={`${baseId}-secret`}
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
        autoFocus
        data-testid="terminal-credential-reentry-secret"
      />
      <SaveSecretRow
        state={saveRowState}
        checked={save}
        onCheckedChange={setSave}
        secretNoun={secretNoun}
        label={saveLabel}
        hint={saveHint}
        onTurnOnSaving={openCredentialStorageSetup}
        testIdPrefix="terminal-credential-reentry"
      />
      <div className="credential-reentry__actions">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onCancel}
          data-testid="terminal-credential-reentry-cancel"
        >
          {t("credentialReentry.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          onClick={handleSubmit}
          data-testid="terminal-credential-reentry-submit"
        >
          {t("credentialReentry.submit")}
        </Button>
      </div>
    </form>
  );
}

/**
 * The re-entry target for a terminal tab's own config, or `null` when its auth
 * method has no secret to re-enter. The overlays read it to know whether
 * "Update credentials" will show, and so whether it is the primary action
 * (#6485).
 */
export function useCredentialReentryTarget(tabId: string): CredentialReentryTarget | null {
  const config = useAppStore((s) => s.tabContent[tabId]?.config);
  const connectionId = useAppStore((s) => s.tabContent[tabId]?.connectionId);
  return useMemo(() => credentialReentryTarget(config, connectionId), [config, connectionId]);
}

/** Options for {@link useCredentialReentry}: {@link CredentialReentry}'s props plus `shown`. */
export interface CredentialReentryOptions extends CredentialReentryProps {
  /**
   * Whether the surface shows re-entry now. Default `true`. While `false` the
   * parts are null and the form closes, so a later auth failure starts from
   * the button again, as a freshly mounted {@link CredentialReentry} would.
   */
  shown?: boolean;
}

/**
 * The two parts of inline credential re-entry, for a surface that places them
 * apart (#7934): the "Update credentials" button, for the surface's action row,
 * and the opened form, for its body. Exactly one is non-null while the tab has
 * a secret to re-enter; both are null when it has none.
 */
export interface CredentialReentryParts {
  /** "Update credentials", shown while the form is closed. */
  openButton: ReactNode;
  /** The re-entry form, shown once opened; Cancel closes it again. */
  form: ReactNode;
}

/**
 * Inline credential re-entry split into its button and its form (#7934). A
 * session-end strip puts the button in its action row, beside Retry, so every
 * strip lays out its actions the same way; {@link CredentialReentry} renders
 * the two in place for a surface that shows them together.
 */
export function useCredentialReentry({
  tabId,
  target: targetOverride,
  onSubmit,
  primary = false,
  copyPublicKey = true,
  shown = true,
}: CredentialReentryOptions): CredentialReentryParts {
  const [open, setOpen] = useState(false);
  const derived = useCredentialReentryTarget(tabId);
  const target = targetOverride !== undefined ? targetOverride : derived;

  // Hidden: close the form during render (React's "adjust state on a prop
  // change" pattern), so it never reopens by itself.
  if (!shown && open) setOpen(false);
  if (!shown || !target) return { openButton: null, form: null };
  if (!open) {
    return {
      openButton: (
        <Button
          variant={primary ? "primary" : "secondary"}
          size="sm"
          onClick={() => setOpen(true)}
          data-primary-action={primary || undefined}
          data-testid="terminal-credential-reentry-open-btn"
        >
          {t("credentialReentry.open")}
        </Button>
      ),
      form: null,
    };
  }
  return {
    openButton: null,
    form: (
      <CredentialReentryForm
        tabId={tabId}
        target={target}
        onCancel={() => setOpen(false)}
        onSubmit={onSubmit}
        copyPublicKey={copyPublicKey}
      />
    ),
  };
}

/**
 * Inline credential re-entry for a tab whose credentials the server rejected
 * (#3089). Rendered by the terminal overlays only for a structurally-detected
 * auth failure; renders nothing when the tab's auth method has no secret to
 * re-enter. Collapsed to an "Update credentials" button until opened; Cancel
 * collapses it again and leaves the tab in its auth-failed state.
 */
export function CredentialReentry(props: CredentialReentryProps) {
  const { openButton, form } = useCredentialReentry(props);
  return <>{openButton ?? form}</>;
}
