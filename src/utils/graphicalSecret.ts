/**
 * Connect-time password of a VNC/RDP connection (#3803, #3818).
 *
 * A remote-desktop connection runs on this computer, and its saved password
 * lives only in this computer's credential store — never in
 * `connections.json` and never on an agent host. At connect time the password
 * is taken from the settings (a form's Save and connect), else from the
 * credential store, else prompted for. The prompt's Save box writes it to the
 * same store entry, but only once the connect has succeeded (#5197): the
 * result carries the write as `saveOnceConnected`, and the caller hands it to
 * {@link holdTypedGraphicalSecret} with the tab it opened. A typo is never
 * saved, and a stored password is never deleted here.
 *
 * The secret only ever goes into the in-memory tab config handed to this
 * computer's remote-desktop backend; it is never logged.
 */
import { saveAfterStorageChoice } from "@/utils/credentialStorageChoice";
import { resolveCredential, storeCredential } from "@/services/api";
import { holdGraphicalSecretUntilConnected } from "@/utils/graphicalSecretOnceConnected";
import type { RequestPassword } from "@/store/slices/passwordPromptSlice";
import {
  credentialStoreNeedsUnlock,
  ensureCredentialStoreUnlocked,
} from "@/utils/ensureCredentialStoreUnlocked";
import { frontendWarn } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import {
  credentialReadDetails,
  credentialReadNotice,
  toCredentialReadError,
} from "@/utils/credentialReadError";
import { toastingSaveFailure } from "@/utils/credentialSaveFailure";

/** Outcome of {@link resolveGraphicalSettings}. */
export type GraphicalSettingsResult =
  | {
      status: "resolved";
      settings: Record<string, unknown>;
      /**
       * Present when the user typed the password with Save ticked: the store
       * write, to run only once the connect succeeded (see
       * {@link holdTypedGraphicalSecret}). Never run it before.
       */
      saveOnceConnected?: () => Promise<void>;
    }
  | { status: "canceled" };

/**
 * Hold a typed password's store write until the remote-desktop tab `tabId`
 * connects (#5197). A no-op for a result that carries no write.
 */
export function holdTypedGraphicalSecret(tabId: string, result: GraphicalSettingsResult): void {
  if (result.status !== "resolved" || !result.saveOnceConnected) return;
  void holdGraphicalSecretUntilConnected(tabId, result.saveOnceConnected);
}

export type { RequestPassword };

export interface ResolveGraphicalSettingsOptions {
  /**
   * The credential-store id the password is kept under, or `null` when the
   * connection has none yet (then it is prompted for, without a Save box).
   */
  credentialId: string | null;
  /** The external connection file of a saved connection (#3591); else `null`. */
  sourceFile?: string | null;
  /** The connection's settings. Never mutated. */
  settings: Record<string, unknown>;
  requestPassword: RequestPassword;
  /**
   * Connection name for the prompt title, so a queued prompt says which
   * connect it belongs to (#4312, #4475). Omitted keeps the generic title.
   */
  label?: string;
  /**
   * Display name of the connection type (e.g. `"VNC"`), so the prompt is
   * titled after the real transport (#5617). Omitted keeps the SSH title.
   */
  transport?: string;
}

function readString(settings: Record<string, unknown>, key: string): string {
  const value = settings[key];
  return typeof value === "string" ? value : "";
}

/**
 * The settings to connect with: `settings` plus the password, taken from the
 * settings, the credential store or a prompt (see the module docs).
 */
export async function resolveGraphicalSettings({
  credentialId,
  sourceFile = null,
  settings,
  requestPassword,
  label,
  transport,
}: ResolveGraphicalSettingsOptions): Promise<GraphicalSettingsResult> {
  if (readString(settings, "password").length > 0) {
    return { status: "resolved", settings };
  }
  const withPassword = (
    password: string
  ): Extract<GraphicalSettingsResult, { status: "resolved" }> => ({
    status: "resolved",
    settings: { ...settings, password },
  });
  const labelOption = {
    ...(label ? { label } : {}),
    ...(transport ? { transport } : {}),
  };
  const host = readString(settings, "host");
  const username = readString(settings, "username");

  // Without an id there is no stored secret, and a prompted one could not be
  // stored either.
  if (credentialId === null) {
    const answer = await requestPassword(host, username, "", "password", {
      allowSave: false,
      ...labelOption,
    });
    return answer === null ? { status: "canceled" } : withPassword(answer.password);
  }

  // A locked master-password store must be unlocked before the lookup (#1144).
  if (!(await ensureCredentialStoreUnlocked({ authMethod: "password" }))) {
    return { status: "canceled" };
  }
  let stored: string | null = null;
  let notice = "";
  // The store's technical reason, behind the prompt's "Details" (#7183).
  let noticeDetails = "";
  try {
    stored = await resolveCredential(credentialId, "password", sourceFile);
  } catch (err) {
    // Fall back to prompting, but do not make a failed read look like "no
    // saved password": log it and say why the user is asked (#4520).
    frontendWarn(
      "graphical_secret",
      `Failed to read the saved remote-desktop password: ${errorMessage(err)}`
    );
    const readError = toCredentialReadError(err);
    notice = credentialReadNotice(readError);
    noticeDetails = credentialReadDetails(readError);
  }
  if (stored) return withPassword(stored);

  const promptOptions = { ...labelOption, ...(noticeDetails ? { noticeDetails } : {}) };
  const answer =
    Object.keys(promptOptions).length > 0
      ? await requestPassword(host, username, notice, "password", promptOptions)
      : await requestPassword(host, username, notice, "password");
  if (answer === null) return { status: "canceled" };
  const entered = answer.password;
  const result = withPassword(entered);
  if (entered && answer.shouldSave) {
    // Held, not written: a typo must never replace or create the saved entry.
    // No storage chosen yet: ask where once it has connected (#5867).
    // A write the store refuses shows an error toast with the reason (#6964).
    result.saveOnceConnected = toastingSaveFailure(
      { kind: "password", name: label || host },
      async () => {
        await saveAfterStorageChoice(() =>
          storeCredential(credentialId, "password", entered, sourceFile)
        );
      },
      "graphical_secret"
    );
  }
  return result;
}

/**
 * The password stored for a remote-desktop connection that is not set to
 * "Save password", or `null` (#6566).
 *
 * A prompt's Save box stores the password even when the connection's own
 * option is off, so the next connect must find it. This lookup never asks:
 * a store locked behind a master password is left locked (a VNC server may
 * need no password at all), and a failed read counts as nothing stored. The
 * tab asks for the password if the server then rejects the connect.
 */
export async function storedGraphicalPassword(
  credentialId: string,
  sourceFile: string | null = null
): Promise<string | null> {
  if (credentialStoreNeedsUnlock({ authMethod: "password" })) return null;
  try {
    const stored = await resolveCredential(credentialId, "password", sourceFile);
    return stored ? stored : null;
  } catch (err) {
    frontendWarn(
      "graphical_secret",
      `Failed to read the saved remote-desktop password: ${errorMessage(err)}`
    );
    return null;
  }
}
