/**
 * Connect a remote agent the way a user asks for it: unlock the credential store
 * when it holds the secret, ask for the password or an encrypted key's
 * passphrase when there is none, and ask again when the saved one was
 * rejected. Used by the agent's row and by every "Connect agent" elsewhere
 * (#6063).
 *
 * The secret is resolved by {@link resolveConnectSecret}, the same call agent
 * Test in the editor makes (#10130): one implementation decides whether a
 * password or passphrase is needed and asks for it, so Test and Connect never
 * disagree.
 */
import { agentSchemaFrom } from "@/components/DynamicForm/agentSchema";
import { storeCredential } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import type { PasswordPromptKind, RequestPassword } from "@/store/slices/passwordPromptSlice";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { SettingsSchema } from "@/types/schema";
import { authFailureSecretCanHelp } from "@/utils/backendErrorCode";
import { saveAfterStorageChoice } from "@/utils/credentialStorageChoice";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { resolveConnectSecret } from "@/utils/resolveConnectSecret";
import { toastCredentialSaveFailed } from "@/utils/credentialSaveFailure";

export interface ConnectAgentDeps {
  requestPassword: RequestPassword;
  connectRemoteAgent: (agentId: string, password?: string) => Promise<void>;
  /** The secret is settled and the attempt begins. */
  onAttempt?: () => void;
  /**
   * A key passphrase the caller already knows: the one a key made with
   * "Generate new key…" in the agent's editor was given (#10069, as #7075 for
   * SSH). Used for key sign-in as is: no store lookup, no prompt, never saved
   * from here.
   */
  knownKeyPassphrase?: string;
  /**
   * Sign in again… after a rejected sign-in (#10131): ask for the password or
   * passphrase even when one is saved, and connect with what is typed.
   */
  reenter?: boolean;
}

/**
 * The sign-in fields before the connection-type registry is loaded, so a
 * password agent is still asked for its password. Once loaded, the agent signs
 * in with the SSH type's own fields (#10055).
 */
const SIGN_IN_BEFORE_REGISTRY: SettingsSchema = {
  groups: [
    {
      key: "authentication",
      label: "Authentication",
      fields: [
        { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
        { key: "username", label: "Username", fieldType: { type: "text" }, required: true },
        {
          key: "password",
          label: "Password",
          fieldType: { type: "password" },
          required: false,
          visibleWhen: { field: "authMethod", equals: "password" },
        },
      ],
    },
  ],
};

/** The schema agent Test resolves its secret with: the SSH type's sign-in fields. */
function agentSignInSchema(): SettingsSchema {
  const ssh = useAppStore.getState().connectionTypes.find((ct) => ct.typeId === "ssh")?.schema;
  return ssh ? agentSchemaFrom(ssh) : SIGN_IN_BEFORE_REGISTRY;
}

/**
 * Keep the secret the user typed, when the user chose to: a password as the
 * agent's password, a key passphrase as its key passphrase (#10130). The
 * backend then turns the agent's "Save credentials" on (#6977), so the next
 * connect reads it. A write the store refuses shows an error toast with the
 * reason (#6964).
 */
async function keepSecret(
  agent: RemoteAgentDefinition,
  kind: PasswordPromptKind,
  typed: string
): Promise<void> {
  // No storage chosen yet: ask where now that it connected (#5867).
  await saveAfterStorageChoice(() => storeCredential(agent.id, kind, typed)).catch(
    (err: unknown) => {
      frontendLog("agent_node", `Failed to store credential: ${errorMessage(err)}`);
      toastCredentialSaveFailed({ kind, name: agent.name }, err, "agent_node");
    }
  );
}

/** Why the prompt asks again after a saved secret of `kind` was rejected. */
function savedRejectedNotice(kind: PasswordPromptKind): string {
  return kind === "key_passphrase"
    ? "The saved passphrase doesn't unlock the key. It is kept — enter the passphrase to connect."
    : "The saved password was rejected. It is kept — enter the password to connect.";
}

/**
 * Connect `agent`. Resolves `true` when it connected and `false` when the user
 * declined to unlock or to give a password; rejects when connecting failed.
 */
export async function connectAgentWithCredentials(
  agent: RemoteAgentDefinition,
  { requestPassword, connectRemoteAgent, onAttempt, knownKeyPassphrase, reenter }: ConnectAgentDeps
): Promise<boolean> {
  const { config } = agent;
  // A shared credential (#3557) is never deleted on rejection nor replaced by a
  // per-agent secret.
  const sharedCredential = Boolean(config.credentialRef?.trim());
  // Sign in again asks even for a password kept in the agent's settings.
  const settings: Record<string, unknown> = reenter
    ? { ...config, password: undefined }
    : { ...config };
  // The agent's name titles each prompt, so a queued prompt says which agent it
  // is for (#4475); the Save box starts as its own flag (#6977).
  const secret = await resolveConnectSecret({
    schema: agentSignInSchema(),
    settings,
    connectionId: agent.id,
    requestPassword,
    label: agent.name,
    transport: "SSH",
    knownKeyPassphrase,
    reenter: reenter === true,
    // A shared credential that gave no secret says why and offers the fix
    // (Edit remote agent, or Settings ▸ Passwords ▸ Shared credentials, #9754).
    sharedCredentialOwner: { kind: "agent", id: agent.id },
  });
  if (secret.status === "canceled") return false;
  onAttempt?.();
  const resolved = secret.status === "resolved" ? secret : null;

  try {
    await connectRemoteAgent(agent.id, resolved?.secret);
  } catch (err) {
    // Gate the stored-credential replacement on the typed, locale-independent
    // auth signal, never on the English text of an error. A server that does
    // not accept the method is never asked again (#8842): the error says what
    // it accepts instead. A secret just typed is not asked for again here:
    // the row offers Sign in again… (#10131).
    if (resolved?.source !== "stored" || !authFailureSecretCanHelp(err)) throw err;
    const kind = resolved.credentialType;
    const keyPath = kind === "key_passphrase" && config.keyPath?.trim() ? config.keyPath : "";
    const promptLabel = { label: agent.name, transport: "SSH", ...(keyPath ? { keyPath } : {}) };
    // The saved secret is KEPT (#5156): a rejection can be transient, so only
    // the user replaces it, and only after the retry connects.
    const retry = sharedCredential
      ? await requestPassword(
          config.host,
          config.username,
          "The shared credential was rejected — enter it for this connect, or rotate it in Settings ▸ Passwords.",
          kind,
          { allowSave: false, ...promptLabel }
        )
      : await requestPassword(config.host, config.username, savedRejectedNotice(kind), kind, {
          savedRejected: true,
          ...promptLabel,
        });
    if (!retry) return false;
    await connectRemoteAgent(agent.id, retry.password);
    if (!sharedCredential && retry.shouldSave) await keepSecret(agent, kind, retry.password);
    return true;
  }
  // The prompt's own answer carries its Save choice (#4474), so the connect
  // awaited in between can never pick up another prompt's choice.
  if (resolved?.source === "prompt" && resolved.shouldSave && !sharedCredential) {
    await keepSecret(agent, resolved.credentialType, resolved.secret);
  }
  return true;
}
