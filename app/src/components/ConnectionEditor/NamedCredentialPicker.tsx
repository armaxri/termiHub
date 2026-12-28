import { useCallback, useMemo, useState } from "react";
import { Field, Select } from "@/components/ui";
import type { SelectOption } from "@/components/ui";
import { FieldLink } from "@/components/ui/FieldLink";
import { useNamedCredentials } from "@/hooks/useNamedCredentials";
import { useSharedCredentialStore } from "@/hooks/useSharedCredentialStore";
import { useAppStore } from "@/store/appStore";
import {
  SharedCredentialDialog,
  type SharedCredentialDialogMode,
} from "@/components/Settings/SharedCredentialDialog";
import { settingAnchor } from "@/components/Settings/settingsAnchors";
import type { NamedCredential } from "@/types/generated/NamedCredential";
import type { NamedCredentialKind } from "@/types/generated/NamedCredentialKind";

/** Select value meaning "no shared credential — use this connection's own". */
const OWN_CREDENTIAL_VALUE = "__own__";
/** Select value shown while the reference points at a credential that is gone. */
const MISSING_VALUE = "__missing__";
/** Select value of the last entry, which opens the create dialog (#9757). */
const NEW_CREDENTIAL_VALUE = "__new__";
/** The create entry's words, in the list and in the line shown without the list. */
const NEW_CREDENTIAL_LABEL = "New shared credential…";

interface NamedCredentialPickerProps {
  /** The connection's auth method; only `password` and `key` use a secret. */
  authMethod: string | undefined;
  /** The current `credentialRef`, or undefined for a per-connection secret. */
  value: string | undefined;
  /** Called with the chosen credential id, or undefined for "own secret". */
  onChange: (credentialRef: string | undefined) => void;
}

/** What {@link showPasswordSourcePicker} decides on. */
export interface PasswordSourcePickerState {
  /** Shared credentials of the kind the auth method needs. */
  matchingCount: number;
  /** The current `credentialRef`, if any. */
  value: string | undefined;
}

/**
 * Whether the Password / Passphrase source list shows (#9757): once a
 * matching shared credential exists, or one is selected. Without one, a hint
 * line offers to create one instead. The one place to change that rule.
 */
export function showPasswordSourcePicker({
  matchingCount,
  value,
}: PasswordSourcePickerState): boolean {
  return matchingCount > 0 || Boolean(value);
}

/** The kind of shared credential an auth method can use, if any. */
function kindFor(authMethod: string | undefined): NamedCredentialKind | null {
  if (authMethod === "password") return "password";
  if (authMethod === "key") return "key_passphrase";
  return null;
}

/** The "Settings ▸ Passwords" link to the Shared credentials section (#9757). */
function SharedCredentialsSettingsLink() {
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  return (
    <FieldLink
      onGoToField={() =>
        openSettingsTab({ category: "security", section: settingAnchor("sharedCredentials") })
      }
      testId="named-credential-settings-link"
    >
      Settings ▸ Passwords
    </FieldLink>
  );
}

/**
 * Connection-editor control to use a shared named credential (#3557) instead
 * of this connection's own password / key passphrase. Offers only credentials
 * of the kind the auth method needs, and last "New shared credential…", which
 * opens the dialog Settings ▸ Passwords uses and selects what it creates
 * (#9757). While {@link showPasswordSourcePicker} hides the list, a hint line
 * offers the same create and links to Settings. Hidden when the auth method
 * needs no secret.
 */
export function NamedCredentialPicker({ authMethod, value, onChange }: NamedCredentialPickerProps) {
  const { entries } = useNamedCredentials();
  const { unavailable, ensureUnlocked } = useSharedCredentialStore();
  const [dialog, setDialog] = useState<SharedCredentialDialogMode | null>(null);
  const kind = kindFor(authMethod);

  const matching = useMemo(
    () => entries.filter((e) => e.credential.kind === kind),
    [entries, kind]
  );
  const selected = value ? matching.find((e) => e.credential.id === value) : undefined;
  const missing = Boolean(value) && !selected;
  const canCreate = unavailable === null;

  const openCreate = useCallback(async () => {
    if (kind && (await ensureUnlocked())) setDialog({ kind: "create", credentialKind: kind });
  }, [kind, ensureUnlocked]);
  const handleCreated = useCallback(
    (credential: NamedCredential) => onChange(credential.id),
    [onChange]
  );

  if (!kind) return null;

  const createDialog = (
    <SharedCredentialDialog
      mode={dialog}
      entries={entries}
      onClose={() => setDialog(null)}
      onCreated={handleCreated}
    />
  );

  if (!showPasswordSourcePicker({ matchingCount: matching.length, value })) {
    if (!canCreate) return null;
    return (
      <div data-testid="named-credential-offer">
        <p className="settings-form__hint">
          Use one {kind === "password" ? "password" : "passphrase"} for several connections:{" "}
          <FieldLink onGoToField={() => void openCreate()} testId="named-credential-offer-new">
            {NEW_CREDENTIAL_LABEL}
          </FieldLink>{" "}
          Manage them in <SharedCredentialsSettingsLink />.
        </p>
        {createDialog}
      </div>
    );
  }

  const ownLabel =
    kind === "password" ? "This connection's password" : "This connection's passphrase";
  const options: SelectOption[] = [
    { value: OWN_CREDENTIAL_VALUE, label: ownLabel },
    ...matching.map((e) => ({ value: e.credential.id, label: e.credential.name })),
  ];
  if (missing) {
    options.push({ value: MISSING_VALUE, label: "Missing shared credential", disabled: true });
  }
  if (canCreate) options.push({ value: NEW_CREDENTIAL_VALUE, label: NEW_CREDENTIAL_LABEL });

  const hint = missing ? (
    "The selected shared credential no longer exists (or holds a different kind of secret). Choose another one, or use this connection's own."
  ) : selected ? (
    <>
      Uses the shared credential — change or rotate it once in <SharedCredentialsSettingsLink /> for
      every connection that uses it.
    </>
  ) : undefined;

  const handleSelect = (next: string) => {
    if (next === NEW_CREDENTIAL_VALUE) void openCreate();
    else onChange(next === OWN_CREDENTIAL_VALUE ? undefined : next);
  };

  return (
    <div data-testid="named-credential-picker">
      <Field
        label={kind === "password" ? "Password source" : "Passphrase source"}
        variant="settings"
        hint={hint}
        hintVariant={missing ? "warning" : "default"}
      >
        <Select
          value={missing ? MISSING_VALUE : (value ?? OWN_CREDENTIAL_VALUE)}
          onChange={handleSelect}
          options={options}
          data-testid="named-credential-select"
        />
      </Field>
      {createDialog}
    </div>
  );
}
