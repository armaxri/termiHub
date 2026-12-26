/**
 * Inline credential re-entry after an authentication rejection (#3089).
 *
 * A tab whose server rejected its credentials lands in the terminal,
 * non-retryable `authFailed` state. Retrying would re-send the same
 * rejected secret, so the terminal overlays let the user enter a new one — a
 * password, or a key passphrase and/or a different key file — and reconnect
 * the tab with it, without editing the saved connection first.
 *
 * Saving follows the connect-time password prompt: a ticked "Save" box writes
 * the secret to the credential store under the connection's existing key, the
 * same entry the next connect reads — but only once the reconnect reaches an
 * established session (#5156), so a mistyped secret never replaces the saved
 * one. Otherwise it is used for this attempt only. The secret only ever goes into the in-memory tab config and the
 * credential store — it is never logged.
 *
 * Whether re-entry is offered at all is decided structurally by the callers
 * (`authFailed` region status, `auth_failed` spawn-error kind), never by
 * parsing message text.
 */
import { reportingSaveFailure, toastReentrySaveFailed } from "@/utils/credentialSaveFailure";
import { storeCredential } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { collectLiveTabs } from "@/store/layoutHelpers";
import type { PasswordPromptKind } from "@/store/slices/passwordPromptSlice";
import type { ConnectionConfig } from "@/types/terminal";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import { saveAfterStorageChoice } from "@/utils/credentialStorageChoice";
import { frontendError } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { persistSecretOnceConnected } from "@/utils/persistSecretOnceConnected";

/** The auth methods whose secret the user can re-enter. */
type ReentryAuthMethod = "password" | "key";

/** What the re-entry form offers for one tab. */
export interface CredentialReentryTarget {
  authMethod: ReentryAuthMethod;
  host: string;
  username: string;
  /** The key file the tab connected with (key auth), else `""`. */
  keyPath: string;
  /** The session runs on an agent: its key path is on the agent host. */
  agentHosted: boolean;
  /**
   * The credential-store id a ticked "Save" writes to — the saved connection's
   * id — or `null` when there is no per-connection entry to write: an unsaved
   * tab, an agent-hosted session (its credentials never live in this
   * computer's store) or a shared named credential (rotated in Settings).
   */
  credentialId: string | null;
  /** The initial state of the "Save" box: the connection's `savePassword`. */
  saveDefault: boolean;
  /**
   * Set when the user name and domain are re-enterable too (RDP, #6933): a
   * rejected RDP sign-in is as often a wrong user name or a missing domain as
   * a wrong password. Carries the current domain (`""` when none); the current
   * user name is {@link username}. Absent for every other connection type,
   * whose form asks for the secret only.
   */
  identity?: { domain: string };
}

/** What the user entered in the form. */
export interface CredentialReentryInput {
  /** The password or key passphrase (may be empty for an unencrypted key). */
  secret: string;
  /** The key file to use (key auth only). */
  keyPath?: string;
  /** Whether to write the secret to the credential store. */
  save: boolean;
  /** The user name to sign in as (targets with `identity` only). */
  username?: string;
  /** The Windows domain (targets with `identity` only; `""` for none). */
  domain?: string;
}

function readString(settings: Record<string, unknown>, key: string): string {
  const value = settings[key];
  return typeof value === "string" ? value : "";
}

/**
 * The re-entry target for a tab's connection config, or `null` when its auth
 * method has no secret to re-enter (SSH agent, keyboard-interactive only, a
 * local shell, …). `connectionId` is the saved connection the tab was opened
 * from, if any.
 */
export function credentialReentryTarget(
  config: ConnectionConfig | undefined,
  connectionId?: string
): CredentialReentryTarget | null {
  if (!config) return null;
  const settings = (config.config ?? {}) as Record<string, unknown>;
  const authMethod = readString(settings, "authMethod");
  if (authMethod !== "password" && authMethod !== "key") return null;

  const agentHosted = config.type === "remote-session";
  const sharedCredential = readString(settings, "credentialRef").trim() !== "";
  return {
    authMethod,
    host: readString(settings, "host"),
    username: readString(settings, "username"),
    keyPath: authMethod === "key" ? readString(settings, "keyPath") : "",
    agentHosted,
    credentialId: agentHosted || sharedCredential ? null : (connectionId ?? null),
    saveDefault: settings.savePassword === true,
  };
}

/** The credential-store type a re-entered secret is kept under. */
function reentryCredentialType(authMethod: ReentryAuthMethod): PasswordPromptKind {
  return authMethod === "key" ? "key_passphrase" : "password";
}

/**
 * Write a re-entered secret under the connection's credential-store key.
 * Rejects when the write fails (logged here; the secret is never logged).
 */
async function writeReenteredSecret(
  target: CredentialReentryTarget,
  credentialId: string,
  secret: string
): Promise<void> {
  const sourceFile =
    currentConnectionsView().connections.find((c) => c.id === credentialId)?.sourceFile ?? null;
  try {
    await storeCredential(
      credentialId,
      reentryCredentialType(target.authMethod),
      secret,
      sourceFile
    );
  } catch (err) {
    frontendError(
      "credential_reentry",
      `Failed to store re-entered credential: ${errorMessage(err)}`
    );
    throw err;
  }
}

/**
 * Reconnect `tabId` with the re-entered credential: put it (and a changed key
 * file) into the tab's in-memory config and start a fresh connect. A requested
 * save is written only once that connect is established (#5156); a rejected or
 * failed reconnect leaves the saved secret untouched. A locked store is
 * unlocked before the reconnect, so the later write never prompts. Resolves
 * `false` when the save cannot happen (the unlock was declined) — the reconnect
 * still runs with the credential, used for this attempt only. A write that
 * fails after connecting is reported with a toast.
 */
export async function reconnectWithReenteredCredentials(
  tabId: string,
  target: CredentialReentryTarget,
  input: CredentialReentryInput
): Promise<boolean> {
  let saved = true;
  const credentialId = target.credentialId;
  let saveOnConnect = input.save && credentialId !== null && input.secret.length > 0;
  // A locked master-password store must be unlocked before it can be written.
  if (
    saveOnConnect &&
    !(await ensureCredentialStoreUnlocked({ authMethod: target.authMethod, savePassword: true }))
  ) {
    saved = false;
    saveOnConnect = false;
  }

  const store = useAppStore.getState();
  const tab = collectLiveTabs(store).find((t) => t.id === tabId);
  if (!tab) return saved;
  const settings: Record<string, unknown> = { ...(tab.config.config ?? {}) };
  settings.password = input.secret;
  if (target.authMethod === "key" && input.keyPath !== undefined) {
    settings.keyPath = input.keyPath;
  }
  store.setTabConnectionConfig(tabId, { ...tab.config, config: settings } as ConnectionConfig);
  // A fresh create with the new credential — never a re-attach of the failed
  // (or never-started) session.
  store.startFreshShellForTab(tabId);
  if (saveOnConnect && credentialId !== null) {
    const secret = input.secret;
    // A write the store refuses shows its reason (#6964).
    void persistSecretOnceConnected(
      tabId,
      reportingSaveFailure(async () => {
        // No storage chosen yet: ask where now that it connected (#5867, #9016).
        await saveAfterStorageChoice(() => writeReenteredSecret(target, credentialId, secret));
      }, toastReentrySaveFailed)
    );
  }
  return saved;
}
