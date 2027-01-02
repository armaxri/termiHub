/**
 * Shared connect-time secret resolution for the connection editor.
 *
 * Both **Save and connect** and **Test** (#3284) need the same answer to
 * "does this connection need a password / key passphrase that is not in the
 * live form, and if so, what is it?". The lookup order is:
 *
 * 1. Decide whether a secret is needed from the schema: a visible, empty
 *    password field (password auth) or an encrypted key (key auth — an
 *    unreadable key file counts as encrypted so it never fails silently, #885).
 * 2. When the connection references a shared named credential (#3557) or has a
 *    persisted id, pass the credential-store unlock gate (#1144) and try the
 *    stored credential — only the named one when a reference is set.
 * 3. Otherwise prompt via `requestPassword`. With a named reference the prompt
 *    offers no Save box: the shared credential is rotated in Settings, never
 *    replaced by a per-connection secret.
 *
 * This helper **never persists anything**: it does not store a prompt-entered
 * secret (Save and connect does that itself when the result's `shouldSave` says
 * the prompt's Save box was checked) and never logs the secret. Callers splice the returned secret into
 * an in-memory connect/probe config only.
 */

import { isSshKeyEncrypted } from "@/services/api";
import type { SettingsSchema } from "@/types/schema";
import type {
  PasswordPromptKind,
  PasswordPromptOptions,
  RequestPassword,
} from "@/store/slices/passwordPromptSlice";
import { ensureCredentialStoreUnlockedForConnect } from "@/utils/ensureCredentialStoreUnlocked";
import { resolveConnectionCredential } from "@/utils/resolveConnectionCredential";
import { credentialReadDetails, credentialReadNotice } from "@/utils/credentialReadError";
import { findKeyPassphrasePromptInfo, findPasswordPromptInfo } from "@/utils/schemaDefaults";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { storedSecretAuthMethod } from "@/utils/storedConnectSecret";
import {
  sharedCredentialMissingNotice,
  type SharedCredentialOwner,
} from "@/utils/sharedCredentialMissing";

/** Outcome of {@link resolveConnectSecret}. */
export type ConnectSecretResult =
  /** The live config already carries everything needed — nothing to resolve. */
  | { status: "none" }
  /** A secret was resolved; splice it into the config under `passwordKey`. */
  | {
      status: "resolved";
      passwordKey: string;
      secret: string;
      /**
       * Whether it came from the credential store, an interactive prompt, or
       * the caller (`knownKeyPassphrase`: a key generated in the editor, #7075).
       */
      source: "stored" | "prompt" | "known";
      credentialType: PasswordPromptKind;
      /**
       * Whether the user ticked this prompt's own "Save password" box
       * (#4474). Always `false` for a stored secret or a prompt without a
       * Save box. The caller persists the secret when it is `true`.
       */
      shouldSave: boolean;
    }
  /**
   * The user dismissed the unlock dialog (`at: "unlock"`) or the password
   * prompt (`at: "prompt"`), so a caller can offer the right next step (#5881).
   */
  | { status: "canceled"; at: "unlock" | "prompt" };

export interface ResolveConnectSecretOptions {
  /** The schema driving the form (connection type's schema, or the agent schema). */
  schema: SettingsSchema | undefined;
  /** The live form settings. Never mutated. */
  settings: Record<string, unknown>;
  /**
   * The persisted id that keys the credential store, or `null` for a
   * connection with no saved record (create flow) — then no stored credential
   * can exist, so the store is skipped and the user is prompted directly.
   */
  connectionId: string | null;
  /**
   * The external connection file the saved connection lives in (`null` or
   * omitted for the main store) — saved secrets are scoped by file (#3591).
   */
  sourceFile?: string | null;
  /** The store's promise-based prompt (`useAppStore().requestPassword`). */
  requestPassword: RequestPassword;
  /**
   * Whether the prompt may offer its "Save" control. Defaults to `true` (Save &
   * Connect persists a checked Save box itself). Test Connection passes `false`
   * because it never persists a secret, so a Save box there would be a no-op
   * (#3316).
   */
  allowSave?: boolean;
  /**
   * Connection name for the prompt title, so a queued prompt says which
   * connect it belongs to (#4312). Omitted keeps the generic title.
   */
  label?: string;
  /**
   * Display name of the connection type (e.g. `"Telnet"`), so the prompt is
   * titled after the real transport (#5617). Omitted keeps the SSH title.
   */
  transport?: string;
  /**
   * Skip the stored credential and prompt for it, leaving a locked store
   * locked (#5881): the "Type password instead" action after a canceled
   * unlock. Same as choosing "Type password instead" in the unlock dialog.
   */
  skipStoredCredential?: boolean;
  /**
   * A key passphrase the caller already knows — the one a key made with
   * "Generate new key…" in the editor was given (#7075). Used for key auth
   * as is: no store lookup, no prompt, never saved from here.
   */
  knownKeyPassphrase?: string;
  /**
   * Ask for the secret again after a rejected sign-in (#10131): the stored one
   * is not read (so no unlock is asked for), and the prompt still offers Save,
   * so a corrected secret can replace the saved one.
   */
  reenter?: boolean;
  /**
   * What references a shared credential that gave no secret (#9754): the
   * prompt then says why and offers the fix (its editor, or Settings ▸
   * Passwords). Omitted keeps the plain prompt.
   */
  sharedCredentialOwner?: SharedCredentialOwner;
}

/**
 * Resolve the password / key passphrase a connect or test needs but the live
 * form does not carry. See the module docs for the lookup order.
 */
export async function resolveConnectSecret({
  schema,
  settings,
  connectionId,
  sourceFile,
  requestPassword,
  allowSave = true,
  label,
  transport,
  skipStoredCredential = false,
  knownKeyPassphrase,
  reenter = false,
  sharedCredentialOwner,
}: ResolveConnectSecretOptions): Promise<ConnectSecretResult> {
  if (!schema) return { status: "none" };

  if (knownKeyPassphrase) {
    const known = findKeyPassphrasePromptInfo(schema, settings, true);
    if (known) {
      return {
        status: "resolved",
        passwordKey: known.passwordKey,
        secret: knownKeyPassphrase,
        source: "known",
        credentialType: "key_passphrase",
        shouldSave: false,
      };
    }
  }

  // For key auth, prompt based on the key's actual encryption rather than the
  // savePassword flag (#885). If the file can't be read, default to prompting.
  let keyEncrypted = false;
  if (settings.authMethod === "key") {
    keyEncrypted = await withLoggedFallback(
      isSshKeyEncrypted((settings.keyPath as string) ?? ""),
      true,
      "connect",
      "inspect the SSH key (assuming it is encrypted)",
      "debug"
    );
  }
  const keyPrompt = findKeyPassphrasePromptInfo(schema, settings, keyEncrypted);
  const promptInfo = findPasswordPromptInfo(schema, settings) ?? keyPrompt;
  if (!promptInfo) return { status: "none" };

  const credentialType: PasswordPromptKind = keyPrompt ? "key_passphrase" : "password";
  const host = (settings[promptInfo.hostKey] as string) ?? "";
  const username = (settings[promptInfo.usernameKey] as string) ?? "";
  // A type without an auth method (FTP, VNC, RDP) signs in with its password:
  // its "Save credentials" reads the stored password like SSH's (#10054). The
  // rule is shared with restored tabs and workspace launch (#10060).
  const authMethod =
    keyPrompt && !settings.authMethod ? undefined : storedSecretAuthMethod(settings);

  const credentialRef =
    typeof settings.credentialRef === "string" && settings.credentialRef.trim()
      ? settings.credentialRef
      : undefined;
  // "Connect without saved password" on the unlock dialog (#5188): the store
  // stays locked, so the stored secret is skipped and the prompt offers no Save.
  let storeStaysLocked = skipStoredCredential;
  // Why the prompt asks although a secret may be saved (#6964), or "".
  let notice = "";
  // The store's technical reason, behind the prompt's "Details" (#7183).
  let noticeDetails = "";
  // The fix a shared credential with no secret offers beside the notice (#9754).
  let noticeAction: PasswordPromptOptions["noticeAction"];
  if (authMethod && (connectionId || credentialRef) && !skipStoredCredential && !reenter) {
    // The Save box decides whether a stored secret is read (#6963).
    const savePassword = settings.savePassword === true;
    // Unlock gate (#1144): a locked master-password store must be unlocked
    // before the stored credential can be read.
    const unlock = await ensureCredentialStoreUnlockedForConnect({
      authMethod,
      savePassword,
      credentialRef,
      ...(label ? { waitingConnection: { name: label, transport } } : {}),
    });
    if (unlock === "canceled") return { status: "canceled", at: "unlock" };
    storeStaysLocked = unlock === "skipped";

    const resolution = storeStaysLocked
      ? null
      : await resolveConnectionCredential(
          connectionId ?? "",
          authMethod,
          savePassword,
          credentialRef,
          sourceFile
        );
    if (resolution?.readError) {
      notice = credentialReadNotice(resolution.readError, credentialType);
      noticeDetails = credentialReadDetails(resolution.readError);
    } else if (resolution?.sharedCredentialMissing && sharedCredentialOwner) {
      const missing = sharedCredentialMissingNotice(
        resolution.sharedCredentialMissing,
        credentialType,
        sharedCredentialOwner
      );
      notice = missing.notice;
      noticeAction = missing.action;
    }
    if (resolution?.usedStoredCredential && resolution.password) {
      return {
        status: "resolved",
        passwordKey: promptInfo.passwordKey,
        secret: resolution.password,
        source: "stored",
        credentialType,
        shouldSave: false,
      };
    }
  }

  // Only pass options when there are any, so the default call shape is unchanged.
  const offerSave = allowSave && !credentialRef && !storeStaysLocked;
  const options: PasswordPromptOptions = {
    ...(offerSave ? {} : { allowSave: false }),
    // The Save box starts as the form's own "Save credentials" (#6963).
    ...(offerSave && settings.savePassword !== true ? { saveDefault: false } : {}),
    ...(label ? { label } : {}),
    ...(transport ? { transport } : {}),
    // Name the key a passphrase unlocks (#5617).
    ...(keyPrompt && typeof settings.keyPath === "string" && settings.keyPath.trim()
      ? { keyPath: settings.keyPath }
      : {}),
    ...(noticeDetails ? { noticeDetails } : {}),
    ...(noticeAction ? { noticeAction } : {}),
  };
  const answer =
    Object.keys(options).length === 0
      ? await requestPassword(host, username, notice, credentialType)
      : await requestPassword(host, username, notice, credentialType, options);
  if (answer === null) return { status: "canceled", at: "prompt" };
  return {
    status: "resolved",
    passwordKey: promptInfo.passwordKey,
    secret: answer.password,
    source: "prompt",
    credentialType,
    shouldSave: answer.shouldSave,
  };
}
