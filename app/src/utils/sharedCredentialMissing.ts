/**
 * A shared credential that gave no secret for a connect (#9754): deleted
 * elsewhere, holding the other kind of secret, or with nothing saved. The
 * password prompt states the cause in its notice — the slot of "The saved
 * password was rejected" — and offers the one-click fix as the notice's
 * action: Edit connection (on its Password source field) or Settings ▸
 * Passwords ▸ Shared credentials.
 */
import { settingAnchor } from "@/components/Settings/settingsAnchors";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import type { PromptNoticeAction } from "@/store/slices/passwordPromptSlice";
import type { NamedCredentialMissing } from "@/types/generated/NamedCredentialMissing";
import type { NamedCredentialKind } from "@/types/generated/NamedCredentialKind";
import { clock } from "@/utils/clock";

export type { NamedCredentialMissing };

/** What references the shared credential: a saved connection or a remote agent. */
export interface SharedCredentialOwner {
  kind: "connection" | "agent";
  /** The connection's or agent's id; its editor opens on it. */
  id: string;
}

/** The connection-editor field holding the shared-credential choice. */
export const CREDENTIAL_REF_FIELD = "credentialRef";

function secretWord(kind: NamedCredentialKind): string {
  return kind === "key_passphrase" ? "passphrase" : "password";
}

function heldWord(kind: NamedCredentialKind): string {
  return kind === "key_passphrase" ? "key passphrase" : "password";
}

/** Open the owner's editor on its Password source field. */
function editAction(owner: SharedCredentialOwner): PromptNoticeAction {
  return {
    label: owner.kind === "agent" ? t("agent.action.edit") : t("connection.action.edit"),
    testId: "edit",
    onSelect: () =>
      useAppStore.getState().openConnectionEditorTab(owner.id, undefined, {
        field: CREDENTIAL_REF_FIELD,
        nonce: clock.now(),
      }),
  };
}

/** Open Settings ▸ Passwords on its Shared credentials section. */
const openSharedCredentials: PromptNoticeAction = {
  label: t("sharedCredentialMissing.action.openSharedCredentials"),
  testId: "open-shared-credentials",
  onSelect: () =>
    useAppStore
      .getState()
      .openSettingsTab({ category: "security", section: settingAnchor("sharedCredentials") }),
};

/**
 * The prompt's notice and its action for a shared credential that gave no
 * `credentialType` secret to `owner`.
 */
export function sharedCredentialMissingNotice(
  missing: NamedCredentialMissing,
  credentialType: NamedCredentialKind,
  owner: SharedCredentialOwner
): { notice: string; action: PromptNoticeAction } {
  const secret = secretWord(credentialType);
  if (missing.reason === "empty") {
    return {
      notice: tf("sharedCredentialMissing.notice.empty", { name: missing.name, secret }),
      action: openSharedCredentials,
    };
  }
  const action = editAction(owner);
  if (missing.reason === "wrongKind") {
    return {
      notice: tf("sharedCredentialMissing.notice.wrongKind", {
        name: missing.name,
        held: heldWord(missing.kind),
        secret,
        action: action.label,
      }),
      action,
    };
  }
  return {
    notice: tf("sharedCredentialMissing.notice.notFound", {
      owner: t(
        owner.kind === "agent"
          ? "sharedCredentialMissing.owner.agent"
          : "sharedCredentialMissing.owner.connection"
      ),
      secret,
      action: action.label,
    }),
    action,
  };
}
