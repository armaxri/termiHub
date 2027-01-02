import { useEffect, useId, useRef, useState } from "react";
import { ServerCog } from "lucide-react";
import {
  Modal,
  Button,
  Field,
  Input,
  InlineStatus,
  OffReasonNote,
  Textarea,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { generateSshKey, sshKeygenDefaults, type GeneratedSshKey } from "@/services/api";
import {
  CopyPublicKeyButton,
  CopyPublicKeyResult,
  useCopyPublicKey,
} from "@/components/CopyPublicKey";
import { NewSecretFields } from "@/components/CredentialStorage/NewSecretFields";
import { newSecretOffReason } from "@/utils/newSecretRules";
import { errorMessage } from "@/utils/errorMessage";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { generatedPassphraseNote, useKeyPassphraseHandoff } from "./generatedKeyPassphrase";
import "@/components/Settings/CredentialVault.css";
import "./SshKeyActions.css";

/**
 * Why Generate key is off (#9319), or `null` while it can run: a file to save
 * to first, then a passphrase (optional) typed twice the same.
 */
function generateOffReason(path: string, passphrase: string, confirm: string): string | null {
  if (path.trim() === "") return "Choose where to save the key.";
  return newSecretOffReason(passphrase, confirm, { kind: "passphrase", optional: true });
}

/**
 * Whether a refusal is about the Key file itself (#10166): the backend never
 * overwrites a key, and says "<path> already exists. Choose another name…".
 * That error belongs on the Key file field, the one the user has to change.
 */
function isKeyFileTaken(message: string): boolean {
  return message.includes("already exists");
}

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
  const [pathError, setPathError] = useState<string | null>(null);
  const pathRef = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<GeneratedSshKey | null>(null);
  const copy = useCopyPublicKey({ publicKey: result?.publicKey ?? "" });
  // The new key has a passphrase; the value itself is handed off, not kept.
  const [hasPassphrase, setHasPassphrase] = useState(false);
  const handoff = useKeyPassphraseHandoff();

  // Fresh defaults each time the dialog opens; nothing typed is kept.
  useEffect(() => {
    if (!open) return;
    setPassphrase("");
    setConfirm("");
    setError(null);
    setPathError(null);
    setResult(null);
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

  // Any length is accepted, so the strength meter claims no minimum (#8645).
  const offReason = generateOffReason(path, passphrase, confirm);
  const canGenerate = offReason === null;
  const offReasonId = useId();

  /** Runs the generate; `false` when it failed and the dialog already says why. */
  const attemptGenerate = async (): Promise<boolean> => {
    if (!canGenerate) return true;
    setError(null);
    setPathError(null);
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
      return true;
    } catch (err) {
      const message = errorMessage(err);
      if (isKeyFileTaken(message)) {
        setPathError(message);
        pathRef.current?.focus();
      } else {
        setError(message);
      }
      return false;
    }
  };

  // A failed generate rejects the button's click, like the unlock dialog
  // (#5629, #10166): the button goes back to rest with no success flash and
  // no toast (`errorToast={false}`), and the inline error is the feedback.
  const handleGenerate = async () => {
    if (!(await attemptGenerate())) throw new Error("generate failed");
  };

  const form = (
    <form id="generate-ssh-key-form" className="credential-vault__form">
      <p className="credential-vault__note">
        Creates a new Ed25519 key. An existing file is never overwritten.
      </p>
      <Field
        label="Key file"
        htmlFor="generate-ssh-key-path"
        error={pathError ?? undefined}
        hint={
          path.trim()
            ? `The public key is saved next to it as ${fileName(path.trim())}.pub.`
            : undefined
        }
      >
        <Input
          ref={pathRef}
          id="generate-ssh-key-path"
          value={path}
          onChange={(e) => {
            setPath(e.target.value);
            setPathError(null);
          }}
          spellCheck={false}
          autoFocus
          data-testid="generate-ssh-key-path"
        />
      </Field>
      <NewSecretFields
        secret={passphrase}
        confirm={confirm}
        onSecretChange={setPassphrase}
        onConfirmChange={setConfirm}
        kind="passphrase"
        noun="passphrase"
        optional
        strength
        emptyHint="Without a passphrase, anyone who gets the key file can use it."
        testIdPrefix="generate-ssh-key-passphrase"
        inputTestId="generate-ssh-key-passphrase"
        confirmTestId="generate-ssh-key-confirm"
        strengthTestId="generate-ssh-key-strength"
        mismatchTestId="generate-ssh-key-mismatch"
      />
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
        <InlineStatus kind="error" role="alert" message={error} testId="generate-ssh-key-error" />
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
      <CopyPublicKeyResult status={copy.status} testId="generate-ssh-key-copy-status" />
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
            <CopyPublicKeyButton key="copy" action={copy} testId="generate-ssh-key-copy" />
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
            <OffReasonNote
              key="reason"
              reasons={[
                offReason && {
                  id: offReasonId,
                  text: offReason,
                  testId: "generate-ssh-key-submit-reason",
                },
              ]}
            />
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
              disabledReasonId={offReason ? offReasonId : undefined}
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
