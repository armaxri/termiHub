/**
 * Connect a remote agent the way a user asks for it: unlock the credential store
 * when it holds the password, ask for the password when there is none, and ask
 * again when the saved one was rejected. Used by the agent's row and by every
 * "Connect agent" elsewhere (#6063).
 */
import { storeCredential } from "@/services/api";
import type { RequestPassword } from "@/store/slices/passwordPromptSlice";
import type { RemoteAgentDefinition } from "@/types/connection";
import { authFailureSecretCanHelp } from "@/utils/backendErrorCode";
import { saveAfterStorageChoice } from "@/utils/credentialStorageChoice";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { resolveConnectionCredential } from "@/utils/resolveConnectionCredential";
import { credentialReadDetails, credentialReadNotice } from "@/utils/credentialReadError";
import { toastCredentialSaveFailed } from "@/utils/credentialSaveFailure";
import { sharedCredentialMissingNotice } from "@/utils/sharedCredentialMissing";

export interface ConnectAgentDeps {
  requestPassword: RequestPassword;
  connectRemoteAgent: (agentId: string, password?: string) => Promise<void>;
  /** The store is usable and the attempt begins. */
  onAttempt?: () => void;
  /**
   * A key passphrase the caller already knows: the one a key made with
   * "Generate new key…" in the agent's editor was given (#10069, as #7075 for
   * SSH). Used for key sign-in as is: no store lookup, no prompt, never saved
   * from here.
   */
  knownKeyPassphrase?: string;
}

/**
 * Keep the password the user typed, when the user chose to. The backend then
 * turns the agent's "Save credentials" on (#6977), so the next connect reads
 * it. A write the store refuses shows an error toast with the reason (#6964).
 */
async function keepPassword(agent: RemoteAgentDefinition, typed: string): Promise<void> {
  // No storage chosen yet: ask where now that it connected (#5867).
  await saveAfterStorageChoice(() => storeCredential(agent.id, "password", typed)).catch(
    (err: unknown) => {
      frontendLog("agent_node", `Failed to store credential: ${errorMessage(err)}`);
      toastCredentialSaveFailed({ kind: "password", name: agent.name }, err, "agent_node");
    }
  );
}

/**
 * Connect `agent`. Resolves `true` when it connected and `false` when the user
 * declined to unlock or to give a password; rejects when connecting failed.
 */
export async function connectAgentWithCredentials(
  agent: RemoteAgentDefinition,
  { requestPassword, connectRemoteAgent, onAttempt, knownKeyPassphrase }: ConnectAgentDeps
): Promise<boolean> {
  const { config } = agent;
  if (knownKeyPassphrase && config.authMethod === "key") {
    onAttempt?.();
    await connectRemoteAgent(agent.id, knownKeyPassphrase);
    return true;
  }
  // Unlock first: on success the stored credential resolves below.
  const proceed = await ensureCredentialStoreUnlocked({
    authMethod: config.authMethod,
    savePassword: config.savePassword === true,
    credentialRef: config.credentialRef,
  });
  if (!proceed) return false;
  onAttempt?.();

  const resolution = await resolveConnectionCredential(
    agent.id,
    config.authMethod,
    config.savePassword === true,
    config.credentialRef
  );
  // A shared credential (#3557) is never deleted on rejection nor replaced by a
  // per-agent secret.
  const sharedCredential = resolution.namedCredentialId !== undefined;
  // The agent's name titles each prompt, so a queued prompt says which agent it
  // is for (#4475).
  const promptLabel = { label: agent.name };

  let password: string | undefined;
  // The prompt's own answer carries its Save choice (#4474), so the connect
  // awaited in between can never pick up another prompt's choice.
  let keep = false;
  if (resolution.usedStoredCredential && resolution.password) {
    password = resolution.password;
  } else if (config.authMethod === "password" && !config.password) {
    // A shared credential that gave no secret says why and offers the fix
    // (Edit remote agent, or Settings ▸ Passwords ▸ Shared credentials, #9754).
    const missingShared = resolution.sharedCredentialMissing
      ? sharedCredentialMissingNotice(resolution.sharedCredentialMissing, "password", {
          kind: "agent",
          id: agent.id,
        })
      : undefined;
    // A store that could not be read says why it asks (#6964).
    const notice = resolution.readError
      ? credentialReadNotice(resolution.readError)
      : (missingShared?.notice ?? "");
    // Its technical reason goes behind the prompt's "Details" (#7183).
    const noticeDetails = resolution.readError ? credentialReadDetails(resolution.readError) : "";
    // The Save box starts as the agent's own flag (#6977); saving turns it on.
    // A shared credential offers none: a typed secret is never kept per-agent
    // in its place (#3557).
    const answer = await requestPassword(config.host, config.username, notice, "password", {
      ...promptLabel,
      saveDefault: config.savePassword === true,
      ...(sharedCredential ? { allowSave: false } : {}),
      ...(noticeDetails ? { noticeDetails } : {}),
      ...(missingShared ? { noticeAction: missingShared.action } : {}),
    });
    if (!answer) return false;
    password = answer.password;
    keep = answer.shouldSave && !sharedCredential;
  }

  try {
    await connectRemoteAgent(agent.id, password);
  } catch (err) {
    // Gate the stored-credential replacement on the typed, locale-independent
    // auth signal, never on the English text of an error. A server that does
    // not accept password sign-in is never asked again (#8842): the error
    // says what it accepts instead.
    if (!resolution.usedStoredCredential || !authFailureSecretCanHelp(err)) throw err;
    // The saved password is KEPT (#5156): a rejection can be transient, so only
    // the user replaces it, and only after the retry connects.
    const retry = sharedCredential
      ? await requestPassword(
          config.host,
          config.username,
          "The shared credential was rejected — enter it for this connect, or rotate it in Settings ▸ Passwords.",
          "password",
          { allowSave: false, ...promptLabel }
        )
      : await requestPassword(
          config.host,
          config.username,
          "The saved password was rejected. It is kept — enter the password to connect.",
          "password",
          { savedRejected: true, ...promptLabel }
        );
    if (!retry) return false;
    await connectRemoteAgent(agent.id, retry.password);
    if (!sharedCredential && retry.shouldSave) await keepPassword(agent, retry.password);
    return true;
  }
  if (keep && password !== undefined) await keepPassword(agent, password);
  return true;
}
