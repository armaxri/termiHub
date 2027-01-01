import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/services/api", () => ({
  isSshKeyEncrypted: vi.fn(),
}));
vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlockedForConnect: vi.fn(),
}));
vi.mock("@/utils/resolveConnectionCredential", () => ({
  resolveConnectionCredential: vi.fn(),
}));

import { isSshKeyEncrypted } from "@/services/api";
import { ensureCredentialStoreUnlockedForConnect } from "@/utils/ensureCredentialStoreUnlocked";
import { resolveConnectionCredential } from "@/utils/resolveConnectionCredential";
import type { SettingsSchema } from "@/types/schema";
import { resolveConnectSecret, type ResolveConnectSecretOptions } from "./resolveConnectSecret";

const mockedKeyEncrypted = vi.mocked(isSshKeyEncrypted);
const mockedUnlock = vi.mocked(ensureCredentialStoreUnlockedForConnect);
const mockedResolve = vi.mocked(resolveConnectionCredential);

/** SSH-like schema: password field visible only for password auth. */
const SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "conn",
      label: "Connection",
      fields: [
        { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
        { key: "username", label: "User", fieldType: { type: "text" }, required: false },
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
} as unknown as SettingsSchema;

const PASSWORD_SETTINGS = {
  host: "h.example",
  username: "alice",
  authMethod: "password",
  savePassword: true,
};
const KEY_SETTINGS = {
  host: "h.example",
  username: "alice",
  authMethod: "key",
  keyPath: "/k",
  savePassword: true,
};

describe("resolveConnectSecret", () => {
  let requestPassword: ReturnType<typeof vi.fn<ResolveConnectSecretOptions["requestPassword"]>>;

  beforeEach(() => {
    vi.clearAllMocks();
    requestPassword = vi.fn<ResolveConnectSecretOptions["requestPassword"]>();
    mockedUnlock.mockResolvedValue("unlocked");
    mockedResolve.mockResolvedValue({
      password: null,
      usedStoredCredential: false,
      credentialType: "password",
    });
    mockedKeyEncrypted.mockResolvedValue(false);
  });

  it("returns none when no schema is available", async () => {
    const r = await resolveConnectSecret({
      schema: undefined,
      settings: PASSWORD_SETTINGS,
      connectionId: "c1",
      requestPassword,
    });
    expect(r).toEqual({ status: "none" });
  });

  it("returns none when the password is already typed into the form", async () => {
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: { ...PASSWORD_SETTINGS, password: "typed" },
      connectionId: "c1",
      requestPassword,
    });
    expect(r).toEqual({ status: "none" });
    expect(mockedResolve).not.toHaveBeenCalled();
    expect(requestPassword).not.toHaveBeenCalled();
  });

  it("uses the stored password of a type without an auth method, like FTP (#10054)", async () => {
    const ftpSchema = {
      groups: [
        {
          key: "auth",
          label: "Authentication",
          fields: [
            { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
            { key: "username", label: "User", fieldType: { type: "text" }, required: false },
            {
              key: "password",
              label: "Password",
              fieldType: { type: "password" },
              required: false,
              visibleWhen: { field: "anonymous", equals: false },
            },
          ],
        },
      ],
    } as unknown as SettingsSchema;
    mockedResolve.mockResolvedValue({
      password: "stored-pw",
      usedStoredCredential: true,
      credentialType: "password",
    });
    const r = await resolveConnectSecret({
      schema: ftpSchema,
      settings: { host: "ftp.example", username: "u", anonymous: false, savePassword: true },
      connectionId: "c1",
      requestPassword,
    });
    expect(mockedResolve).toHaveBeenCalledWith("c1", "password", true, undefined, undefined);
    expect(r).toMatchObject({ status: "resolved", secret: "stored-pw", source: "stored" });
    expect(requestPassword).not.toHaveBeenCalled();
  });

  it("returns none for an unencrypted key", async () => {
    mockedKeyEncrypted.mockResolvedValue(false);
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: KEY_SETTINGS,
      connectionId: "c1",
      requestPassword,
    });
    expect(r).toEqual({ status: "none" });
  });

  it("starts the prompt's Save box unticked when Save credentials is off (#6963)", async () => {
    requestPassword.mockResolvedValue({ password: "typed", shouldSave: false });
    await resolveConnectSecret({
      schema: SCHEMA,
      settings: { ...PASSWORD_SETTINGS, savePassword: false },
      connectionId: "c1",
      requestPassword,
    });
    expect(mockedResolve).toHaveBeenCalledWith("c1", "password", false, undefined, undefined);
    expect(requestPassword).toHaveBeenCalledWith("h.example", "alice", "", "password", {
      saveDefault: false,
    });
  });

  it("uses the stored credential without prompting", async () => {
    mockedResolve.mockResolvedValue({
      password: "stored",
      usedStoredCredential: true,
      credentialType: "password",
    });
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: PASSWORD_SETTINGS,
      connectionId: "c1",
      requestPassword,
    });
    expect(mockedUnlock).toHaveBeenCalledWith({ authMethod: "password", savePassword: true });
    expect(mockedResolve).toHaveBeenCalledWith("c1", "password", true, undefined, undefined);
    expect(requestPassword).not.toHaveBeenCalled();
    expect(r).toEqual({
      status: "resolved",
      passwordKey: "password",
      secret: "stored",
      source: "stored",
      credentialType: "password",
      shouldSave: false,
    });
  });

  it("prompts for a passphrase-protected key when nothing is stored", async () => {
    mockedKeyEncrypted.mockResolvedValue(true);
    requestPassword.mockResolvedValue({ password: "pass", shouldSave: false });
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: KEY_SETTINGS,
      connectionId: "c1",
      requestPassword,
    });
    // The prompt names the key the passphrase unlocks (#5617).
    expect(requestPassword).toHaveBeenCalledWith("h.example", "alice", "", "key_passphrase", {
      keyPath: "/k",
    });
    expect(r).toEqual({
      status: "resolved",
      passwordKey: "password",
      secret: "pass",
      source: "prompt",
      credentialType: "key_passphrase",
      shouldSave: false,
    });
  });

  it("says in the prompt why the saved passphrase could not be read (#6964)", async () => {
    mockedKeyEncrypted.mockResolvedValue(true);
    mockedResolve.mockResolvedValue({
      password: null,
      usedStoredCredential: false,
      credentialType: "key_passphrase",
      readError: {
        kind: "unavailable",
        store: "os_keychain",
        reason: "NoStorageAccess: no secret service",
        message: "m",
      },
    });
    requestPassword.mockResolvedValue({ password: "pass", shouldSave: false });
    await resolveConnectSecret({
      schema: SCHEMA,
      settings: KEY_SETTINGS,
      connectionId: "c1",
      requestPassword,
    });
    expect(requestPassword).toHaveBeenCalledWith(
      "h.example",
      "alice",
      "termiHub couldn't reach the Secret Service keyring, so the saved passphrase couldn't be read. Enter the passphrase to connect, or choose Master password in Settings ▸ Passwords.",
      "key_passphrase",
      // The raw reason sits behind the prompt's Details (#7183).
      { keyPath: "/k", noticeDetails: "NoStorageAccess: no secret service" }
    );
  });

  it("returns the prompt's own Save choice with the secret (#4474)", async () => {
    requestPassword.mockResolvedValue({ password: "pw", shouldSave: true });
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: PASSWORD_SETTINGS,
      connectionId: "c1",
      requestPassword,
    });
    expect(r).toMatchObject({ status: "resolved", source: "prompt", shouldSave: true });
  });

  it("treats an unreadable key file as encrypted (prompts)", async () => {
    mockedKeyEncrypted.mockRejectedValue(new Error("unreadable"));
    requestPassword.mockResolvedValue({ password: "pass", shouldSave: false });
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: KEY_SETTINGS,
      connectionId: "c1",
      requestPassword,
    });
    expect(r.status).toBe("resolved");
  });

  it("skips the store entirely when there is no connection id (unsaved)", async () => {
    requestPassword.mockResolvedValue({ password: "typed-in-prompt", shouldSave: false });
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: PASSWORD_SETTINGS,
      connectionId: null,
      requestPassword,
    });
    expect(mockedUnlock).not.toHaveBeenCalled();
    expect(mockedResolve).not.toHaveBeenCalled();
    expect(requestPassword).toHaveBeenCalledWith("h.example", "alice", "", "password");
    expect(r).toMatchObject({ status: "resolved", source: "prompt", secret: "typed-in-prompt" });
  });

  it("returns canceled when the unlock gate is dismissed", async () => {
    mockedUnlock.mockResolvedValue("canceled");
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: PASSWORD_SETTINGS,
      connectionId: "c1",
      requestPassword,
    });
    expect(r).toEqual({ status: "canceled", at: "unlock" });
    expect(requestPassword).not.toHaveBeenCalled();
  });

  it("connect without saved password: prompts without Save and skips the store (#5188)", async () => {
    mockedUnlock.mockResolvedValue("skipped");
    requestPassword.mockResolvedValue({ password: "typed", shouldSave: false });
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: PASSWORD_SETTINGS,
      connectionId: "c1",
      requestPassword,
    });
    expect(mockedResolve).not.toHaveBeenCalled();
    expect(requestPassword).toHaveBeenCalledWith("h.example", "alice", "", "password", {
      allowSave: false,
    });
    expect(r).toMatchObject({ status: "resolved", source: "prompt", secret: "typed" });
  });

  it("skipStoredCredential: prompts without Save, never opening the unlock gate (#5881)", async () => {
    requestPassword.mockResolvedValue({ password: "typed", shouldSave: false });
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: PASSWORD_SETTINGS,
      connectionId: "c1",
      requestPassword,
      skipStoredCredential: true,
    });
    expect(mockedUnlock).not.toHaveBeenCalled();
    expect(mockedResolve).not.toHaveBeenCalled();
    expect(requestPassword).toHaveBeenCalledWith("h.example", "alice", "", "password", {
      allowSave: false,
    });
    expect(r).toMatchObject({ status: "resolved", source: "prompt", secret: "typed" });
  });

  it("returns canceled when the password prompt is dismissed", async () => {
    requestPassword.mockResolvedValue(null);
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: PASSWORD_SETTINGS,
      connectionId: "c1",
      requestPassword,
    });
    expect(r).toEqual({ status: "canceled", at: "prompt" });
  });

  it("asks the prompt to hide its Save control when allowSave is false (#3316)", async () => {
    requestPassword.mockResolvedValue({ password: "pw", shouldSave: false });
    const r = await resolveConnectSecret({
      schema: SCHEMA,
      settings: PASSWORD_SETTINGS,
      connectionId: null,
      requestPassword,
      allowSave: false,
    });
    expect(requestPassword).toHaveBeenCalledWith("h.example", "alice", "", "password", {
      allowSave: false,
    });
    expect(r).toMatchObject({ status: "resolved", source: "prompt", secret: "pw" });
  });

  it("leaves the prompt's Save control available by default (#3316)", async () => {
    requestPassword.mockResolvedValue({ password: "pw", shouldSave: false });
    await resolveConnectSecret({
      schema: SCHEMA,
      settings: PASSWORD_SETTINGS,
      connectionId: null,
      requestPassword,
    });
    expect(requestPassword).toHaveBeenCalledWith("h.example", "alice", "", "password");
  });

  it("names the connection in the prompt when given a label (#4312)", async () => {
    requestPassword.mockResolvedValue({ password: "pw", shouldSave: false });
    await resolveConnectSecret({
      schema: SCHEMA,
      settings: PASSWORD_SETTINGS,
      connectionId: null,
      requestPassword,
      label: "Prod DB",
    });
    expect(requestPassword).toHaveBeenCalledWith("h.example", "alice", "", "password", {
      label: "Prod DB",
    });
  });
});

/**
 * Telnet auto-login (#3393) reuses the SSH credential path: its schema gates
 * the password on `authMethod === "password"` (auto-login) and defaults to
 * `"none"` (manual login in the terminal).
 */
describe("resolveConnectSecret — telnet auto-login schema", () => {
  const TELNET_SCHEMA: SettingsSchema = {
    groups: [
      {
        key: "telnet",
        label: "Telnet",
        fields: [
          { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
          { key: "port", label: "Port", fieldType: { type: "port" }, required: true },
        ],
      },
      {
        key: "login",
        label: "Login",
        fields: [
          {
            key: "authMethod",
            label: "Login",
            fieldType: {
              type: "select",
              options: [
                { value: "none", label: "Manual" },
                { value: "password", label: "Auto-login" },
              ],
            },
            required: false,
            default: "none",
          },
          {
            key: "username",
            label: "Username",
            fieldType: { type: "text" },
            required: false,
            visibleWhen: { field: "authMethod", equals: "password" },
          },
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
  } as unknown as SettingsSchema;

  const requestPassword = vi.fn<ResolveConnectSecretOptions["requestPassword"]>();

  beforeEach(() => {
    vi.clearAllMocks();
    mockedUnlock.mockResolvedValue("unlocked");
  });

  it("needs no secret for manual login", async () => {
    const r = await resolveConnectSecret({
      schema: TELNET_SCHEMA,
      settings: { host: "sw1", port: 23, authMethod: "none" },
      connectionId: "t1",
      requestPassword,
    });
    expect(r).toEqual({ status: "none" });
    expect(mockedResolve).not.toHaveBeenCalled();
    expect(requestPassword).not.toHaveBeenCalled();
  });

  it("resolves the stored password for auto-login", async () => {
    mockedResolve.mockResolvedValue({
      password: "stored-pw",
      usedStoredCredential: true,
      credentialType: "password",
    });
    const r = await resolveConnectSecret({
      schema: TELNET_SCHEMA,
      settings: {
        host: "sw1",
        port: 23,
        authMethod: "password",
        username: "admin",
        savePassword: true,
      },
      connectionId: "t1",
      requestPassword,
    });
    expect(mockedResolve).toHaveBeenCalledWith("t1", "password", true, undefined, undefined);
    expect(r).toEqual({
      status: "resolved",
      passwordKey: "password",
      secret: "stored-pw",
      source: "stored",
      credentialType: "password",
      shouldSave: false,
    });
  });

  it("titles the auto-login prompt after telnet, not SSH (#5617)", async () => {
    requestPassword.mockResolvedValue({ password: "pw", shouldSave: false });
    await resolveConnectSecret({
      schema: TELNET_SCHEMA,
      settings: {
        host: "sw1",
        port: 23,
        authMethod: "password",
        username: "admin",
        savePassword: true,
      },
      connectionId: null,
      requestPassword,
      label: "Lab switch",
      transport: "Telnet",
    });
    expect(requestPassword).toHaveBeenCalledWith("sw1", "admin", "", "password", {
      label: "Lab switch",
      transport: "Telnet",
    });
  });
  // #7075: a key generated in the editor connects with the passphrase it was
  // given — no store read, no unlock, no prompt, never saved from here.
  describe("knownKeyPassphrase (#7075)", () => {
    it("uses the known passphrase for key auth without a lookup or prompt", async () => {
      const r = await resolveConnectSecret({
        schema: SCHEMA,
        settings: KEY_SETTINGS,
        connectionId: "c1",
        requestPassword,
        knownKeyPassphrase: "test-only-passphrase",
      });
      expect(r).toEqual({
        status: "resolved",
        passwordKey: "password",
        secret: "test-only-passphrase",
        source: "known",
        credentialType: "key_passphrase",
        shouldSave: false,
      });
      expect(mockedUnlock).not.toHaveBeenCalled();
      expect(mockedResolve).not.toHaveBeenCalled();
      expect(requestPassword).not.toHaveBeenCalled();
    });

    it("ignores it for password auth", async () => {
      requestPassword.mockResolvedValue(null);
      await resolveConnectSecret({
        schema: SCHEMA,
        settings: PASSWORD_SETTINGS,
        connectionId: "c1",
        requestPassword,
        knownKeyPassphrase: "test-only-passphrase",
      });
      expect(mockedResolve).toHaveBeenCalled();
    });
  });
});
