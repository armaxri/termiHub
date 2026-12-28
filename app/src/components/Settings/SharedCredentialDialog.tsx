import { useCallback, useEffect, useId, useState } from "react";
import { Button, Field, Input, Modal, OffReasonNote, Select, toast } from "@/components/ui";
import {
  createNamedCredential,
  isNamedCredentialError,
  rotateNamedCredential,
} from "@/services/namedCredentials";
import { t } from "@/i18n/catalog";
import type { NamedCredential } from "@/types/generated/NamedCredential";
import type { NamedCredentialEntry } from "@/types/generated/NamedCredentialEntry";
import type { NamedCredentialKind } from "@/types/generated/NamedCredentialKind";
import { errorMessage } from "@/utils/errorMessage";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import { NewSecretFields } from "@/components/CredentialStorage/NewSecretFields";
import { newSecretOffReason, type SecretKind } from "@/utils/newSecretRules";
import "./CredentialVault.css";
import { quoteName } from "@/utils/joinWords";
import { SHARED_CREDENTIAL_NAME_REQUIRED, sharedCredentialNameError } from "./sharedCredentialName";

/**
 * What the dialog does: create a credential, or rotate the secret of
 * `credential`. Renaming is inline in the list (#9688). A create from the
 * connection editor presets the Kind its auth method needs (#9757).
 */
export type SharedCredentialDialogMode =
  | { kind: "create"; credentialKind?: NamedCredentialKind }
  | { kind: "rotate"; credential: NamedCredential };

interface SharedCredentialDialogProps {
  mode: SharedCredentialDialogMode | null;
  /** The credentials there are, so a taken name is told while typing (#9756). */
  entries?: readonly NamedCredentialEntry[];
  onClose: () => void;
  /** Called with the credential a create made, before the dialog closes (#9757). */
  onCreated?: (credential: NamedCredential) => void;
}

const NO_ENTRIES: readonly NamedCredentialEntry[] = [];

/** Id of the Name input; its field error is `${id}-error`. */
const NAME_INPUT_ID = "shared-credential-name";

/** Id of the Kind select, which its label points at (#9756). */
const KIND_SELECT_ID = "shared-credential-kind";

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
    case "rotate":
      return `Change secret of ${quoteName(mode.credential.name)}`;
  }
}

/**
 * Why Create (or Save) is off (#9756), or `null` while it can run: a name no
 * other credential has, then the secret typed twice the same, as every
 * new-secret dialog asks (#9319).
 */
function submitOffReason(
  mode: SharedCredentialDialogMode,
  name: string,
  taken: boolean,
  kind: SecretKind,
  secret: string,
  confirm: string
): string | null {
  if (mode.kind === "create") {
    if (!name.trim()) return SHARED_CREDENTIAL_NAME_REQUIRED;
    if (taken) return t("savedPasswords.shared.nameTakenReason");
  }
  return newSecretOffReason(secret, confirm, { kind });
}

/** Whether a backend refusal of a create is about the name, not the secret. */
function isNameRefusal(mode: SharedCredentialDialogMode, err: unknown): err is { message: string } {
  return (
    mode.kind === "create" &&
    isNamedCredentialError(err) &&
    err.kind === "invalid" &&
    !/secret/i.test(err.message)
  );
}

/**
 * Create, or rotate the secret of, a shared named credential (#3557). The secret is
 * typed twice, sent to the backend once, and cleared whenever the dialog opens
 * or closes; it is never shown or read back.
 */
export function SharedCredentialDialog({
  mode,
  entries = NO_ENTRIES,
  onClose,
  onCreated,
}: SharedCredentialDialogProps) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<NamedCredentialKind>("password");
  const [secret, setSecret] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  // Name errors sit on the Name field (#9756): the backend's refusal until the
  // name changes, and "Enter a name." once a typed name was cleared.
  const [nameRefusal, setNameRefusal] = useState<string | null>(null);
  const [nameEdited, setNameEdited] = useState(false);
  const offReasonId = useId();
  // A result raised while the dialog is open lands in its status line and
  // vanishes with it (#5830), so it is raised once the dialog closed (#6718).
  const afterClose = useToastAfterClose(mode !== null);

  useEffect(() => {
    setName(mode && mode.kind !== "create" ? mode.credential.name : "");
    setKind(mode?.kind === "rotate" ? mode.credential.kind : (mode?.credentialKind ?? "password"));
    setSecret("");
    setConfirm("");
    setError("");
    setNameRefusal(null);
    setNameEdited(false);
  }, [mode]);

  const creating = mode?.kind === "create";
  const taken = creating ? sharedCredentialNameError(entries, "", name) : null;
  const nameError =
    nameRefusal ?? taken ?? (nameEdited && !name.trim() ? SHARED_CREDENTIAL_NAME_REQUIRED : null);
  const offReason = mode
    ? submitOffReason(mode, name, taken !== null, secretKind(mode, kind), secret, confirm)
    : null;

  const handleSubmit = useCallback(async () => {
    if (!mode || offReason) return;
    setError("");
    try {
      if (mode.kind === "create") {
        const created = await createNamedCredential(name.trim(), kind, secret);
        onCreated?.(created);
      } else {
        await rotateNamedCredential(mode.credential.id, secret);
        const message = `${quoteName(mode.credential.name)} updated for every connection that uses it.`;
        // toast-policy: no-in-place-surface — a rotated secret has no on-screen state
        afterClose(() => toast.success(message));
      }
      onClose();
    } catch (err) {
      if (isNameRefusal(mode, err)) setNameRefusal(err.message);
      else setError(isNamedCredentialError(err) ? err.message : errorMessage(err));
      throw err;
    }
  }, [mode, offReason, name, kind, secret, onClose, onCreated, afterClose]);

  if (!mode) return null;
  const secretLabel = secretKind(mode, kind);

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={<span data-testid="shared-credential-dialog-title">{titleFor(mode)}</span>}
      footer={
        <>
          <OffReasonNote
            reasons={[
              offReason && {
                id: offReasonId,
                text: offReason,
                testId: "shared-credential-submit-reason",
              },
            ]}
          />
          <Button variant="secondary" onClick={onClose} data-testid="shared-credential-cancel">
            Cancel
          </Button>
          <Button
            type="submit"
            form="shared-credential-form"
            variant="primary"
            onClick={handleSubmit}
            errorToast={false}
            disabledReasonId={offReason ? offReasonId : undefined}
            data-testid="shared-credential-submit"
          >
            {mode.kind === "create" ? "Create" : "Save"}
          </Button>
        </>
      }
    >
      <form id="shared-credential-form" className="credential-vault__form">
        {mode.kind === "create" && (
          <Field
            label="Name"
            htmlFor={NAME_INPUT_ID}
            error={nameError ?? undefined}
            errorTestId="shared-credential-name-error"
          >
            <Input
              id={NAME_INPUT_ID}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameEdited(true);
                setNameRefusal(null);
              }}
              placeholder="e.g. Bastion admin"
              autoFocus
              data-testid="shared-credential-name"
            />
          </Field>
        )}
        {mode.kind === "create" && (
          <Field label="Kind" htmlFor={KIND_SELECT_ID}>
            <Select
              id={KIND_SELECT_ID}
              value={kind}
              onChange={(v) => setKind(v === "key_passphrase" ? "key_passphrase" : "password")}
              options={KIND_OPTIONS}
              data-testid="shared-credential-kind"
            />
          </Field>
        )}
        {mode.kind === "rotate" && (
          <p className="credential-vault__note">
            Every connection that uses this credential will use the new {secretLabel} from its next
            connect.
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
      </form>
    </Modal>
  );
}
