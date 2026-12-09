import { useEffect, useState } from "react";
import { Copy, ServerCog } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Modal, Button, Field, Input, InlineStatus, Textarea } from "@/components/ui";
import { PasswordInput } from "@/components/PasswordInput/PasswordInput";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { generateSshKey, sshKeygenDefaults, type GeneratedSshKey } from "@/services/api";
import { ratePassphrase } from "@/utils/passphraseStrength";
import { errorMessage } from "@/utils/errorMessage";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { generatedPassphraseNote, useKeyPassphraseHandoff } from "./generatedKeyPassphrase";
import "@/components/Settings/CredentialVault.css";
import "./SshKeyActions.css";

/** Props for {@link GenerateSshKeyDialog}. */
export interface GenerateSshKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the new private key's path as soon as it is written. */
  onGenerated: (privateKeyPath: string) => void;
  /**
   * Opens "Install on server…" for the new key (#7076). Absent where no
   * server is known (outside an SSH connection form).
   */
  onInstall?: () => void;
}

/** The file name at the end of a path, for the "saved next to it" hint. */
function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

/**
 * "Generate new key…" (#6967): writes an Ed25519 keypair in OpenSSH format,
 * optionally protected by a passphrase. The backend refuses to overwrite an
 * existing file. On success the Key path field is filled and the dialog shows
 * the public key with a "Copy public key" button. A passphrase goes to the
 * connection form around it, which says whether it is saved (#7075).
 */
export function GenerateSshKeyDialog({
  open,
  onOpenChange,
  onGenerated,
  onInstall,
}: GenerateSshKeyDialogProps) {
  const [path, setPath] = useState("");
  const [comment, setComment] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GeneratedSshKey | null>(null);
  const [copyStatus, setCopyStatus] = useState<{ ok: boolean; text: string } | null>(null);
  // The new key has a passphrase; the value itself is handed off, not kept.
  const [hasPassphrase, setHasPassphrase] = useState(false);
  const handoff = useKeyPassphraseHandoff();

  // Fresh defaults each time the dialog opens; nothing typed is kept.
  useEffect(() => {
    if (!open) return;
    setPassphrase("");
    setConfirm("");
    setError(null);
    setResult(null);
    setCopyStatus(null);
    setHasPassphrase(false);
    let cancelled = false;
    void withLoggedFallback(sshKeygenDefaults(), null, "ssh_keygen", "read key defaults").then(
      (d) => {
        if (cancelled || !d) return;
        setPath(d.path);
        setComment(d.comment);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [open]);

  const mismatch = passphrase.length > 0 && confirm.length > 0 && passphrase !== confirm;
  const canGenerate =
    path.trim() !== "" && (passphrase === "" || (confirm === passphrase && !mismatch));
  const strength = ratePassphrase(passphrase);

  const handleGenerate = async () => {
    if (!canGenerate) return;
    setError(null);
    try {
      const key = await generateSshKey({
        path: path.trim(),
        passphrase: passphrase === "" ? undefined : passphrase,
        comment: comment.trim(),
      });
      setPassphrase("");
      setConfirm("");
      setHasPassphrase(passphrase !== "");
      setResult(key);
      onGenerated(key.privateKeyPath);
      // The form uses it for this connection instead of asking again (#7075).
      if (passphrase !== "") {
        handoff?.onGenerated({ keyPath: key.privateKeyPath, passphrase });
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const handleCopy = async () => {
    if (!result) return;
    try {
      await writeClipboard(result.publicKey);
      setCopyStatus({ ok: true, text: "Public key copied to the clipboard." });
    } catch (err) {
      setCopyStatus({ ok: false, text: `Could not copy the public key: ${errorMessage(err)}` });
    }
  };

  const form = (
    <form id="generate-ssh-key-form" className="credential-vault__form">
      <p className="credential-vault__note">
        Creates a new Ed25519 key. An existing file is never overwritten.
      </p>
      <Field
        label="Key file"
        htmlFor="generate-ssh-key-path"
        hint={
          path.trim()
            ? `The public key is saved next to it as ${fileName(path.trim())}.pub.`
            : undefined
        }
      >
        <Input
          id="generate-ssh-key-path"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          spellCheck={false}
          autoFocus
          data-testid="generate-ssh-key-path"
        />
      </Field>
      <Field
        label="Passphrase (optional)"
        htmlFor="generate-ssh-key-passphrase"
        hint={
          passphrase.length > 0 ? (
            <span
              className={`credential-vault__strength credential-vault__strength--${strength.strength}`}
              data-testid="generate-ssh-key-strength"
              aria-live="polite"
            >
              {strength.hint}
            </span>
          ) : (
            "Without a passphrase, anyone who gets the key file can use it."
          )
        }
      >
        <PasswordInput
          id="generate-ssh-key-passphrase"
          className="ui-input"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          data-testid="generate-ssh-key-passphrase"
        />
      </Field>
      {passphrase.length > 0 && (
        <Field
          label="Repeat passphrase"
          htmlFor="generate-ssh-key-confirm"
          error={mismatch ? "The passphrases do not match." : undefined}
        >
          <PasswordInput
            id="generate-ssh-key-confirm"
            className="ui-input"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            data-testid="generate-ssh-key-confirm"
          />
        </Field>
      )}
      <Field
        label="Comment"
        htmlFor="generate-ssh-key-comment"
        hint="Shown after the public key, usually user@host."
      >
        <Input
          id="generate-ssh-key-comment"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          spellCheck={false}
          data-testid="generate-ssh-key-comment"
        />
      </Field>
      {error && (
        <p className="credential-vault__error" role="alert" data-testid="generate-ssh-key-error">
          {error}
        </p>
      )}
    </form>
  );

  const done = result && (
    <div className="credential-vault__form" data-testid="generate-ssh-key-result">
      <InlineStatus
        kind="success"
        message="Key created and set as the key file."
        detail={result.privateKeyPath}
        testId="generate-ssh-key-created"
      />
      <Field label="Public key" htmlFor="generate-ssh-key-public" hint={result.fingerprint}>
        <Textarea
          id="generate-ssh-key-public"
          className="ssh-key-actions__public-key"
          value={result.publicKey}
          readOnly
          rows={3}
          spellCheck={false}
          data-testid="generate-ssh-key-public"
        />
      </Field>
      <p className="credential-vault__note" data-testid="generate-ssh-key-next">
        {onInstall
          ? "Install on server adds the public key to the server's ~/.ssh/authorized_keys. For GitHub or a cloud console, copy it and paste it there."
          : "Add the public key to the server's ~/.ssh/authorized_keys, or paste it into GitHub or your cloud console."}
      </p>
      {hasPassphrase && handoff && (
        <div className="ssh-key-actions" data-testid="generate-ssh-key-passphrase-outcome">
          <InlineStatus
            kind={handoff.saveCredentials ? "success" : "info"}
            message={generatedPassphraseNote(handoff.saveCredentials)}
            testId="generate-ssh-key-passphrase-note"
          />
          {!handoff.saveCredentials && handoff.turnOnSaveCredentials && (
            // The opt-in: ticks the connection's "Save credentials" (#6963).
            <Button
              variant="secondary"
              size="sm"
              onClick={handoff.turnOnSaveCredentials}
              data-testid="generate-ssh-key-save-passphrase"
            >
              Save it with this connection
            </Button>
          )}
        </div>
      )}
      {copyStatus && (
        <InlineStatus
          kind={copyStatus.ok ? "success" : "error"}
          message={copyStatus.text}
          testId="generate-ssh-key-copy-status"
        />
      )}
    </div>
  );

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={<span data-testid="generate-ssh-key-title">Generate new SSH key</span>}
      footer={
        result ? (
          <>
            <Button
              key="copy"
              variant="secondary"
              icon={<Copy size={ICON_SIZE.sm} aria-hidden="true" />}
              onClick={handleCopy}
              errorToast={false}
              data-testid="generate-ssh-key-copy"
            >
              Copy public key
            </Button>
            {onInstall && (
              <Button
                key="install"
                variant="secondary"
                icon={<ServerCog size={ICON_SIZE.sm} aria-hidden="true" />}
                onClick={onInstall}
                data-testid="generate-ssh-key-install"
              >
                Install on server…
              </Button>
            )}
            <Button
              key="close"
              variant="primary"
              onClick={() => onOpenChange(false)}
              data-testid="generate-ssh-key-done"
            >
              Close
            </Button>
          </>
        ) : (
          <>
            <Button key="cancel" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              key="generate"
              type="submit"
              form="generate-ssh-key-form"
              variant="primary"
              onClick={handleGenerate}
              errorToast={false}
              pendingLabel="Generating…"
              disabled={!canGenerate}
              data-testid="generate-ssh-key-submit"
            >
              Generate key
            </Button>
          </>
        )
      }
    >
      {done || form}
    </Modal>
  );
}
