import { useCallback, useEffect, useState } from "react";
import { Button, Field, InlineStatus, Input, Modal, Select, toast } from "@/components/ui";
import {
  createNamedCredential,
  isNamedCredentialError,
  renameNamedCredential,
  rotateNamedCredential,
} from "@/services/namedCredentials";
import type { NamedCredential } from "@/types/generated/NamedCredential";
import type { NamedCredentialKind } from "@/types/generated/NamedCredentialKind";
import { errorMessage } from "@/utils/errorMessage";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import { NewSecretFields } from "@/components/CredentialStorage/NewSecretFields";
import { validateNewSecret, type SecretKind } from "@/utils/newSecretRules";
import "./CredentialVault.css";
import { quoteName } from "@/utils/joinWords";

/** What the dialog does: create a credential, or rename / rotate `credential`. */
export type SharedCredentialDialogMode =
  | { kind: "create" }
  | { kind: "rename"; credential: NamedCredential }
  | { kind: "rotate"; credential: NamedCredential };

interface SharedCredentialDialogProps {
  mode: SharedCredentialDialogMode | null;
  onClose: () => void;
}

/** Display label of a named-credential kind. */
export function kindLabel(kind: NamedCredentialKind): string {
  return kind === "password" ? "Password" : "SSH key passphrase";
}

const KIND_OPTIONS = [
  { value: "password", label: kindLabel("password") },
  { value: "key_passphrase", label: kindLabel("key_passphrase") },
];

/** Whether the dialog's secret is a password or a key passphrase. */
function secretKind(mode: SharedCredentialDialogMode, kind: NamedCredentialKind): SecretKind {
  return (mode.kind === "create" ? kind : mode.credential.kind) === "password"
    ? "password"
    : "passphrase";
}

function titleFor(mode: SharedCredentialDialogMode): string {
  switch (mode.kind) {
    case "create":
      return "New shared credential";
    case "rename":
      return `Rename ${quoteName(mode.credential.name)}`;
    case "rotate":
      return `Change secret of ${quoteName(mode.credential.name)}`;
  }
}

/** Client-side validation mirroring the backend rules; an error or null. */
function validate(
  mode: SharedCredentialDialogMode,
  name: string,
  kind: NamedCredentialKind,
  secret: string,
  confirm: string
): string | null {
  if (mode.kind !== "rotate" && !name.trim()) return "Enter a name.";
  if (mode.kind === "rename") return null;
  return validateNewSecret(secret, confirm, { kind: secretKind(mode, kind) });
}

/**
 * Create, rename, or rotate a shared named credential (#3557). The secret is
 * typed twice, sent to the backend once, and cleared whenever the dialog opens
 * or closes; it is never shown or read back.
 */
export function SharedCredentialDialog({ mode, onClose }: SharedCredentialDialogProps) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<NamedCredentialKind>("password");
  const [secret, setSecret] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  // A result raised while the dialog is open lands in its status line and
  // vanishes with it (#5830), so it is raised once the dialog closed (#6718).
  const afterClose = useToastAfterClose(mode !== null);

  useEffect(() => {
    setName(mode && mode.kind !== "create" ? mode.credential.name : "");
    setKind(mode && mode.kind !== "create" ? mode.credential.kind : "password");
    setSecret("");
    setConfirm("");
    setError("");
  }, [mode]);

  const handleSubmit = useCallback(async () => {
    if (!mode) return;
    const validationError = validate(mode, name, kind, secret, confirm);
    if (validationError) {
      setError(validationError);
      throw new Error(validationError);
    }
    setError("");
    try {
      if (mode.kind === "create") {
        await createNamedCredential(name.trim(), kind, secret);
      } else if (mode.kind === "rename") {
        await renameNamedCredential(mode.credential.id, name.trim());
      } else {
        await rotateNamedCredential(mode.credential.id, secret);
        const message = `${quoteName(mode.credential.name)} updated for every connection that uses it.`;
        // toast-policy: no-in-place-surface — a rotated secret has no on-screen state
        afterClose(() => toast.success(message));
      }
      onClose();
    } catch (err) {
      setError(isNamedCredentialError(err) ? err.message : errorMessage(err));
      throw err;
    }
  }, [mode, name, kind, secret, confirm, onClose, afterClose]);

  if (!mode) return null;
  const secretLabel = secretKind(mode, kind);

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={<span data-testid="shared-credential-dialog-title">{titleFor(mode)}</span>}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="shared-credential-form"
            variant="primary"
            onClick={handleSubmit}
            errorToast={false}
            data-testid="shared-credential-submit"
          >
            {mode.kind === "create" ? "Create" : "Save"}
          </Button>
        </>
      }
    >
      <form id="shared-credential-form" className="credential-vault__form">
        {mode.kind !== "rotate" && (
          <Field label="Name" htmlFor="shared-credential-name">
            <Input
              id="shared-credential-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Bastion admin"
              autoFocus
              data-testid="shared-credential-name"
            />
          </Field>
        )}
        {mode.kind === "create" && (
          <Field label="Kind">
            <Select
              value={kind}
              onChange={(v) => setKind(v === "key_passphrase" ? "key_passphrase" : "password")}
              options={KIND_OPTIONS}
              data-testid="shared-credential-kind"
            />
          </Field>
        )}
        {mode.kind !== "rename" && (
          <>
            {mode.kind === "rotate" && (
              <p className="credential-vault__note">
                Every connection that uses this credential will use the new {secretLabel} from its
                next connect.
              </p>
            )}
            <NewSecretFields
              secret={secret}
              confirm={confirm}
              onSecretChange={setSecret}
              onConfirmChange={setConfirm}
              kind={secretLabel}
              noun={secretLabel}
              error={error}
              autoFocus={mode.kind === "rotate"}
              testIdPrefix="shared-credential"
              inputTestId="shared-credential-secret"
              confirmTestId="shared-credential-confirm"
              errorTestId="shared-credential-error"
            />
          </>
        )}
        {mode.kind === "rename" && error && (
          <InlineStatus
            kind="error"
            role="alert"
            message={error}
            testId="shared-credential-error"
          />
        )}
      </form>
    </Modal>
  );
}
