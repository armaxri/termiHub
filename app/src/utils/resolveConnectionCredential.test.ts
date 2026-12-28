import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/services/api", () => ({
  resolveCredential: vi.fn(),
}));

vi.mock("@/services/namedCredentials", () => ({
  resolveNamedCredential: vi.fn(),
}));

import { resolveCredential } from "@/services/api";
import { resolveNamedCredential } from "@/services/namedCredentials";
import { resolveConnectionCredential } from "./resolveConnectionCredential";

const mockedResolveCredential = vi.mocked(resolveCredential);
const mockedResolveNamed = vi.mocked(resolveNamedCredential);

describe("resolveConnectionCredential", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("the Save box decides whether a stored secret is used (#6963)", () => {
    const cases: Array<{
      auth: "password" | "key";
      save: boolean | undefined;
      reads: boolean;
    }> = [
      { auth: "password", save: true, reads: true },
      { auth: "password", save: false, reads: false },
      { auth: "password", save: undefined, reads: false },
      { auth: "key", save: true, reads: true },
      { auth: "key", save: false, reads: false },
      { auth: "key", save: undefined, reads: false },
    ];
    it.each(cases)(
      "$auth auth, Save $save → reads stored: $reads",
      async ({ auth, save, reads }) => {
        mockedResolveCredential.mockResolvedValue("stored");
        const type = auth === "key" ? "key_passphrase" : "password";

        const result = await resolveConnectionCredential("c", auth, save);

        if (reads) {
          expect(mockedResolveCredential).toHaveBeenCalledWith("c", type, undefined);
          expect(result.usedStoredCredential).toBe(true);
          expect(result.credentialType).toBe(type);
        } else {
          expect(mockedResolveCredential).not.toHaveBeenCalled();
          expect(result.usedStoredCredential).toBe(false);
          expect(result.password).toBeNull();
        }
      }
    );

    it.each(["password", "key"] as const)(
      "%s auth with a shared credential reads it whatever the box says",
      async (auth) => {
        mockedResolveNamed.mockResolvedValue({ secret: "shared", missing: null });

        const result = await resolveConnectionCredential("c", auth, false, "nc-1");

        expect(result.usedStoredCredential).toBe(true);
        expect(mockedResolveCredential).not.toHaveBeenCalled();
      }
    );
  });

  it("resolves stored password for password auth", async () => {
    mockedResolveCredential.mockResolvedValue("stored-pw");

    const result = await resolveConnectionCredential("conn-1", "password", true);

    expect(mockedResolveCredential).toHaveBeenCalledWith("conn-1", "password", undefined);
    expect(result).toEqual({
      password: "stored-pw",
      usedStoredCredential: true,
      credentialType: "password",
    });
  });

  it("looks up an external connection's secret in its own file (#3591)", async () => {
    mockedResolveCredential.mockResolvedValue("ext-pw");

    await resolveConnectionCredential("x", "password", true, undefined, "/team.json");

    expect(mockedResolveCredential).toHaveBeenCalledWith("x", "password", "/team.json");
  });

  it("returns null when no stored password exists", async () => {
    mockedResolveCredential.mockResolvedValue(null);

    const result = await resolveConnectionCredential("conn-1", "password", true);

    expect(mockedResolveCredential).toHaveBeenCalledWith("conn-1", "password", undefined);
    expect(result).toEqual({
      password: null,
      usedStoredCredential: false,
      credentialType: "password",
    });
  });

  it("resolves stored key passphrase when savePassword is true", async () => {
    mockedResolveCredential.mockResolvedValue("key-pass");

    const result = await resolveConnectionCredential("conn-2", "key", true);

    expect(mockedResolveCredential).toHaveBeenCalledWith("conn-2", "key_passphrase", undefined);
    expect(result).toEqual({
      password: "key-pass",
      usedStoredCredential: true,
      credentialType: "key_passphrase",
    });
  });

  it("skips store for agent auth", async () => {
    const result = await resolveConnectionCredential("conn-3", "agent");

    expect(mockedResolveCredential).not.toHaveBeenCalled();
    expect(result).toEqual({
      password: null,
      usedStoredCredential: false,
      credentialType: "password",
    });
  });

  it("skips store for key auth without savePassword", async () => {
    const result = await resolveConnectionCredential("conn-4", "key", false);

    expect(mockedResolveCredential).not.toHaveBeenCalled();
    expect(result).toEqual({
      password: null,
      usedStoredCredential: false,
      credentialType: "password",
    });
  });

  it("treats empty string password as not found", async () => {
    mockedResolveCredential.mockResolvedValue("");

    const result = await resolveConnectionCredential("conn-1", "password", true);

    expect(result).toEqual({
      password: null,
      usedStoredCredential: false,
      credentialType: "password",
    });
  });

  it("treats empty string key passphrase as not found", async () => {
    mockedResolveCredential.mockResolvedValue("");

    const result = await resolveConnectionCredential("conn-2", "key", true);

    expect(result).toEqual({
      password: null,
      usedStoredCredential: false,
      credentialType: "key_passphrase",
    });
  });

  it("falls through on store error for password auth, keeping why (#6964)", async () => {
    mockedResolveCredential.mockRejectedValue(new Error("Store locked"));

    const result = await resolveConnectionCredential("conn-5", "password", true);

    expect(result).toEqual({
      password: null,
      usedStoredCredential: false,
      credentialType: "password",
      readError: { kind: "failed", store: "none", reason: "Store locked", message: "Store locked" },
    });
  });

  it("falls through on store error for key passphrase, keeping why (#6964)", async () => {
    mockedResolveCredential.mockRejectedValue(new Error("Store locked"));

    const result = await resolveConnectionCredential("conn-6", "key", true);

    expect(result.password).toBeNull();
    expect(result.credentialType).toBe("key_passphrase");
    expect(result.readError?.kind).toBe("failed");
  });

  it("keeps the backend's typed read error, so a denial is not 'not found' (#6964)", async () => {
    const denied = {
      kind: "accessDenied",
      store: "os_keychain",
      reason: "PlatformFailure, OSStatus -25293 errSecAuthFailed",
      message: "Failed to read OS keychain entry for conn-7:password: …",
    };
    mockedResolveCredential.mockRejectedValue(denied);

    const result = await resolveConnectionCredential("conn-7", "password", true);

    expect(result.usedStoredCredential).toBe(false);
    expect(result.readError).toEqual(denied);
  });

  it("a missing secret carries no read error", async () => {
    mockedResolveCredential.mockResolvedValue(null);

    const result = await resolveConnectionCredential("conn-8", "password", true);

    expect(result.readError).toBeUndefined();
  });

  it("a shared credential's read error is kept too (#6964)", async () => {
    mockedResolveNamed.mockRejectedValue({
      kind: "unavailable",
      store: "os_keychain",
      reason: "NoStorageAccess: no secret service",
      message: "m",
    });

    const result = await resolveConnectionCredential("conn-9", "password", false, "nc-1");

    expect(result.namedCredentialId).toBe("nc-1");
    expect(result.readError?.kind).toBe("unavailable");
  });

  describe("with a shared named credential (#3557)", () => {
    it("resolves the named credential instead of the per-connection secret", async () => {
      mockedResolveNamed.mockResolvedValue({ secret: "shared-pw", missing: null });

      const result = await resolveConnectionCredential("conn-1", "password", false, "nc-1");

      expect(mockedResolveNamed).toHaveBeenCalledWith("nc-1", "password");
      expect(mockedResolveCredential).not.toHaveBeenCalled();
      expect(result).toEqual({
        password: "shared-pw",
        usedStoredCredential: true,
        credentialType: "password",
        namedCredentialId: "nc-1",
      });
    });

    it("resolves a key passphrase even without savePassword", async () => {
      mockedResolveNamed.mockResolvedValue({ secret: "phrase", missing: null });

      const result = await resolveConnectionCredential("conn-2", "key", false, "nc-2");

      expect(mockedResolveNamed).toHaveBeenCalledWith("nc-2", "key_passphrase");
      expect(result.password).toBe("phrase");
      expect(result.credentialType).toBe("key_passphrase");
      expect(result.namedCredentialId).toBe("nc-2");
    });

    it("never falls back to the per-connection secret when the named one is missing", async () => {
      mockedResolveNamed.mockResolvedValue({ secret: null, missing: { reason: "notFound" } });
      mockedResolveCredential.mockResolvedValue("stale-own");

      const result = await resolveConnectionCredential("conn-1", "password", true, "nc-gone");

      expect(mockedResolveCredential).not.toHaveBeenCalled();
      expect(result).toEqual({
        password: null,
        usedStoredCredential: false,
        credentialType: "password",
        namedCredentialId: "nc-gone",
        sharedCredentialMissing: { reason: "notFound" },
      });
    });

    it.each([
      { reason: "notFound" } as const,
      { reason: "wrongKind", name: "Deploy key", kind: "key_passphrase" } as const,
      { reason: "empty", name: "Ops team" } as const,
    ])("carries why the shared credential gave no secret: $reason (#9754)", async (missing) => {
      mockedResolveNamed.mockResolvedValue({ secret: null, missing });

      const result = await resolveConnectionCredential("conn-1", "password", false, "nc-1");

      expect(result.password).toBeNull();
      expect(result.usedStoredCredential).toBe(false);
      expect(result.readError).toBeUndefined();
      expect(result.sharedCredentialMissing).toEqual(missing);
    });

    it("a found shared secret carries no missing reason", async () => {
      mockedResolveNamed.mockResolvedValue({ secret: "pw", missing: null });

      const result = await resolveConnectionCredential("conn-1", "password", false, "nc-1");

      expect(result.sharedCredentialMissing).toBeUndefined();
    });

    it("treats a store error as not found", async () => {
      mockedResolveNamed.mockRejectedValue(new Error("locked"));

      const result = await resolveConnectionCredential("conn-1", "password", false, "nc-1");

      expect(result.password).toBeNull();
      expect(result.usedStoredCredential).toBe(false);
      expect(result.namedCredentialId).toBe("nc-1");
    });

    it("ignores the reference for agent auth", async () => {
      const result = await resolveConnectionCredential("conn-3", "agent", false, "nc-1");

      expect(mockedResolveNamed).not.toHaveBeenCalled();
      expect(result.password).toBeNull();
      expect(result.namedCredentialId).toBeUndefined();
    });

    it("treats an empty reference as no reference", async () => {
      mockedResolveCredential.mockResolvedValue("own");

      const result = await resolveConnectionCredential("conn-1", "password", true, "");

      expect(mockedResolveNamed).not.toHaveBeenCalled();
      expect(result.password).toBe("own");
      expect(result.namedCredentialId).toBeUndefined();
    });
  });
});
