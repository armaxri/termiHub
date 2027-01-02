/**
 * A remote agent's "Save credentials" has the saved connections' meaning
 * (#6977, after #6963): a stored password / passphrase is read if and only if
 * the flag is on, the prompt's Save box starts as the flag, and a prompt-save
 * stores the secret (the backend then turns the flag on).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { storeCredential } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import type { PasswordPromptOptions } from "@/store/slices/passwordPromptSlice";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import {
  resolveConnectionCredential,
  type CredentialResolution,
} from "@/utils/resolveConnectionCredential";
import { connectAgentWithCredentials } from "./connectAgent";

vi.mock("@/services/api", () => ({ storeCredential: vi.fn(() => Promise.resolve()) }));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendError: vi.fn() }));
vi.mock("@/utils/credentialStorageChoice", () => ({
  saveAfterStorageChoice: vi.fn(async (save: () => Promise<void>) => {
    await save();
    return true;
  }),
}));
vi.mock("@/utils/resolveConnectionCredential", () => ({ resolveConnectionCredential: vi.fn() }));
vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: vi.fn(() => Promise.resolve(true)),
}));

const STORED = "stored-agent-secret";
const TYPED = "typed-agent-secret";

function agent(
  authMethod: "password" | "key",
  savePassword: boolean | undefined
): RemoteAgentDefinition {
  return {
    id: "agent-6977",
    name: "Build Agent",
    config: { host: "build.example.com", port: 22, username: "ci", authMethod, savePassword },
    agentSettings: DEFAULT_AGENT_SETTINGS,
    isExpanded: false,
    connectionState: "disconnected",
  };
}

function resolution(partial: Partial<CredentialResolution>): CredentialResolution {
  return { password: null, usedStoredCredential: false, credentialType: "password", ...partial };
}

/**
 * Mirror the real resolver's #6963 rule: the stored secret is returned only
 * when the caller passes `savePassword === true`.
 */
function storeHoldsSecret() {
  vi.mocked(resolveConnectionCredential).mockImplementation(async (_id, _auth, save) =>
    save === true ? resolution({ password: STORED, usedStoredCredential: true }) : resolution({})
  );
}

const connectRemoteAgent = vi.fn((_id: string, _password?: string) => Promise.resolve());
const requestPassword = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  storeHoldsSecret();
});

describe("connectAgentWithCredentials — Save credentials decides (#6977)", () => {
  it.each([
    { authMethod: "password" as const, savePassword: true, reads: true },
    { authMethod: "password" as const, savePassword: false, reads: false },
    { authMethod: "password" as const, savePassword: undefined, reads: false },
    { authMethod: "key" as const, savePassword: true, reads: true },
    { authMethod: "key" as const, savePassword: false, reads: false },
    { authMethod: "key" as const, savePassword: undefined, reads: false },
  ])(
    "$authMethod auth with Save $savePassword passes the flag and reads=$reads",
    async ({ authMethod, savePassword, reads }) => {
      requestPassword.mockResolvedValue({ password: TYPED, shouldSave: false });
      const a = agent(authMethod, savePassword);

      await connectAgentWithCredentials(a, { requestPassword, connectRemoteAgent });

      expect(vi.mocked(ensureCredentialStoreUnlocked)).toHaveBeenCalledWith(
        expect.objectContaining({ savePassword: savePassword === true })
      );
      expect(vi.mocked(resolveConnectionCredential)).toHaveBeenCalledWith(
        a.id,
        authMethod,
        savePassword === true,
        undefined
      );
      const sent = connectRemoteAgent.mock.calls[0]?.[1];
      if (reads) expect(sent).toBe(STORED);
      else expect(sent).not.toBe(STORED);
    }
  );

  it.each([true, false, undefined])(
    "the password prompt's Save box starts as the agent's flag (%s)",
    async (savePassword) => {
      vi.mocked(resolveConnectionCredential).mockResolvedValue(resolution({}));
      requestPassword.mockResolvedValue({ password: TYPED, shouldSave: false });

      await connectAgentWithCredentials(agent("password", savePassword), {
        requestPassword,
        connectRemoteAgent,
      });

      expect(requestPassword).toHaveBeenCalledWith(
        "build.example.com",
        "ci",
        "",
        "password",
        expect.objectContaining({ saveDefault: savePassword === true, label: "Build Agent" })
      );
      expect(connectRemoteAgent).toHaveBeenCalledWith("agent-6977", TYPED);
    }
  );

  it.each([
    { shouldSave: true, stored: true },
    { shouldSave: false, stored: false },
  ])(
    "a prompt answered with Save $shouldSave stores the password: $stored",
    async ({ shouldSave, stored }) => {
      requestPassword.mockResolvedValue({ password: TYPED, shouldSave });

      await connectAgentWithCredentials(agent("password", false), {
        requestPassword,
        connectRemoteAgent,
      });

      if (stored) {
        expect(vi.mocked(storeCredential)).toHaveBeenCalledWith("agent-6977", "password", TYPED);
      } else {
        expect(vi.mocked(storeCredential)).not.toHaveBeenCalled();
      }
    }
  );
});

// #10069: Save and connect in the editor uses the passphrase of a key
// generated there, as a direct SSH connection's does (#7075).
describe("connectAgentWithCredentials — a generated key's passphrase (#10069)", () => {
  const GENERATED = "generated-key-passphrase";

  it.each([true, false])(
    "connects a key agent with it (Save credentials %s): no lookup, no prompt",
    async (savePassword) => {
      const connected = await connectAgentWithCredentials(agent("key", savePassword), {
        requestPassword,
        connectRemoteAgent,
        knownKeyPassphrase: GENERATED,
      });

      expect(connected).toBe(true);
      expect(connectRemoteAgent).toHaveBeenCalledWith("agent-6977", GENERATED);
      expect(vi.mocked(resolveConnectionCredential)).not.toHaveBeenCalled();
      expect(requestPassword).not.toHaveBeenCalled();
      // Never saved from here: the editor's save already did, or the user chose not to.
      expect(vi.mocked(storeCredential)).not.toHaveBeenCalled();
    }
  );

  it("is not used for password sign-in", async () => {
    requestPassword.mockResolvedValue({ password: TYPED, shouldSave: false });

    await connectAgentWithCredentials(agent("password", false), {
      requestPassword,
      connectRemoteAgent,
      knownKeyPassphrase: GENERATED,
    });

    expect(connectRemoteAgent).toHaveBeenCalledWith("agent-6977", TYPED);
  });
});

// #8842: a server that does not accept password sign-in is never asked for
// the password again; a wrong password still is.
describe("connectAgentWithCredentials — rejected saved password (#8842)", () => {
  const rejected = (authFailure?: unknown) => ({
    code: "auth_failed",
    message: "Authentication failed",
    ...(authFailure ? { details: { authFailure } } : {}),
  });

  it("re-prompts for a wrong saved password", async () => {
    connectRemoteAgent.mockRejectedValueOnce(rejected());
    requestPassword.mockResolvedValue({ password: TYPED, shouldSave: false });
    await connectAgentWithCredentials(agent("password", true), {
      requestPassword,
      connectRemoteAgent,
    });
    expect(requestPassword).toHaveBeenCalledOnce();
    expect(connectRemoteAgent).toHaveBeenLastCalledWith("agent-6977", TYPED);
  });

  it("surfaces an unoffered method instead of asking again", async () => {
    const error = rejected({ reason: "methodNotOffered", acceptedMethods: ["publickey"] });
    connectRemoteAgent.mockRejectedValueOnce(error);
    await expect(
      connectAgentWithCredentials(agent("password", true), { requestPassword, connectRemoteAgent })
    ).rejects.toBe(error);
    expect(requestPassword).not.toHaveBeenCalled();
    expect(vi.mocked(storeCredential)).not.toHaveBeenCalled();
  });
});

// #9754: a shared credential that gives no secret opens the prompt with the
// cause and the fix, never a bare prompt.
describe("connectAgentWithCredentials — shared credential with no secret (#9754)", () => {
  const openConnectionEditorTab = vi.fn();
  const openSettingsTab = vi.fn();

  function sharedAgent(): RemoteAgentDefinition {
    const a = agent("password", false);
    return { ...a, config: { ...a.config, credentialRef: "nc-ops" } };
  }

  beforeEach(() => {
    useAppStore.setState({ openConnectionEditorTab, openSettingsTab });
    requestPassword.mockResolvedValue({ password: TYPED, shouldSave: true });
  });

  it.each([
    {
      missing: { reason: "notFound" } as const,
      notice:
        "This remote agent uses a shared credential that no longer exists. Enter the password for this connect, then choose another source in Edit remote agent.",
      action: "Edit remote agent",
    },
    {
      missing: { reason: "wrongKind", name: "Deploy key", kind: "key_passphrase" } as const,
      notice:
        "The shared credential “Deploy key” holds a key passphrase, not a password. Enter the password for this connect, then choose another source in Edit remote agent.",
      action: "Edit remote agent",
    },
    {
      missing: { reason: "empty", name: "Ops team password" } as const,
      notice:
        "The shared credential “Ops team password” has no saved password. Enter it for this connect, or set it in Settings ▸ Passwords.",
      action: "Open shared credentials",
    },
  ])(
    "$missing.reason: the prompt says why and offers $action",
    async ({ missing, notice, action }) => {
      vi.mocked(resolveConnectionCredential).mockResolvedValue(
        resolution({ namedCredentialId: "nc-ops", sharedCredentialMissing: missing })
      );

      await connectAgentWithCredentials(sharedAgent(), { requestPassword, connectRemoteAgent });

      expect(requestPassword).toHaveBeenCalledWith(
        "build.example.com",
        "ci",
        notice,
        "password",
        expect.objectContaining({
          allowSave: false,
          noticeAction: expect.objectContaining({ label: action }),
        })
      );
      // A typed secret is never saved per-agent in place of the shared one.
      expect(vi.mocked(storeCredential)).not.toHaveBeenCalled();
      expect(connectRemoteAgent).toHaveBeenCalledWith("agent-6977", TYPED);
    }
  );

  it("Edit remote agent opens the agent's editor on its source field", async () => {
    vi.mocked(resolveConnectionCredential).mockResolvedValue(
      resolution({ namedCredentialId: "nc-ops", sharedCredentialMissing: { reason: "notFound" } })
    );

    await connectAgentWithCredentials(sharedAgent(), { requestPassword, connectRemoteAgent });
    const options = requestPassword.mock.calls[0]?.[4] as PasswordPromptOptions;
    options.noticeAction?.onSelect();

    expect(openConnectionEditorTab).toHaveBeenCalledWith(
      "agent-6977",
      undefined,
      expect.objectContaining({ field: "credentialRef" })
    );
  });
});
