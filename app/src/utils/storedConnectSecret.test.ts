import { describe, expect, it, vi, beforeEach } from "vitest";

const resolve = vi.hoisted(() => vi.fn());
vi.mock("@/utils/resolveConnectionCredential", () => ({ resolveConnectionCredential: resolve }));

import { readStoredSecret, readsStoredSecret, storedSecretAuthMethod } from "./storedConnectSecret";

describe("storedConnectSecret (#10060)", () => {
  beforeEach(() => resolve.mockReset());

  it("uses the auth method, else the password, and nothing for anonymous FTP", () => {
    expect(storedSecretAuthMethod({ authMethod: "key" })).toBe("key");
    expect(storedSecretAuthMethod({ authMethod: "agent" })).toBe("agent");
    expect(storedSecretAuthMethod({ host: "h" })).toBe("password");
    expect(storedSecretAuthMethod({ anonymous: true })).toBeUndefined();
  });

  it("reads only with Save credentials on or a shared credential", () => {
    expect(readsStoredSecret({ savePassword: true })).toBe(true);
    expect(readsStoredSecret({ credentialRef: "cred-1" })).toBe(true);
    expect(readsStoredSecret({ credentialRef: "  " })).toBe(false);
    expect(readsStoredSecret({})).toBe(false);
    expect(readsStoredSecret({ authMethod: "agent", savePassword: true })).toBe(false);
    expect(readsStoredSecret({ anonymous: true, savePassword: true })).toBe(false);
  });

  it("returns the stored secret, or null when none is saved", async () => {
    resolve.mockResolvedValueOnce({ password: "pw", usedStoredCredential: true });
    expect(await readStoredSecret("c1", { savePassword: true }, "extra.json")).toBe("pw");
    expect(resolve).toHaveBeenCalledWith("c1", "password", true, undefined, "extra.json");

    resolve.mockResolvedValueOnce({ password: null, usedStoredCredential: false });
    expect(await readStoredSecret("c1", { savePassword: true })).toBeNull();
  });

  it("never touches the store when nothing is read", async () => {
    expect(await readStoredSecret("c1", { savePassword: false })).toBeNull();
    expect(await readStoredSecret("c1", { anonymous: true, savePassword: true })).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
  });
});
