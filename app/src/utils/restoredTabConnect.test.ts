import { describe, expect, it, vi, beforeEach } from "vitest";
import type { SavedConnection } from "@/types/connection";

const resolve = vi.hoisted(() => vi.fn());
vi.mock("@/utils/resolveConnectionCredential", () => ({ resolveConnectionCredential: resolve }));

import { withStoredSecret } from "./restoredTabConnect";

const config = { type: "rdp", config: { host: "build" } };
const saved = (cfg: Record<string, unknown>, type = "rdp"): SavedConnection =>
  ({
    id: "rdp-1",
    name: "Build",
    config: { type, config: cfg },
  }) as unknown as SavedConnection;

describe("withStoredSecret (#7057)", () => {
  beforeEach(() => resolve.mockReset());

  it("resolves a saved password into the in-memory config", async () => {
    resolve.mockResolvedValue({ password: "pw", usedStoredCredential: true });
    const out = await withStoredSecret(
      config,
      saved({ host: "build", authMethod: "password", savePassword: true })
    );
    expect(out.config).toEqual({ host: "build", password: "pw" });
    expect(resolve).toHaveBeenCalledWith("rdp-1", "password", true, undefined, undefined);
  });

  it("leaves the config alone without a saved connection, auth method or secret", async () => {
    expect(await withStoredSecret(config, undefined)).toBe(config);
    expect(await withStoredSecret(config, saved({ host: "build" }))).toBe(config);
    resolve.mockResolvedValue({ password: null, usedStoredCredential: false });
    expect(await withStoredSecret(config, saved({ authMethod: "password" }))).toBe(config);
  });

  // FTP, RDP and VNC have no auth method: they sign in with their password, so
  // "Save credentials" reads it on restore like a sidebar connect (#10060).
  it.each(["ftp", "rdp", "vnc"])(
    "resolves the saved password of a %s connection without an auth method",
    async (type) => {
      resolve.mockResolvedValue({ password: "pw", usedStoredCredential: true });
      const out = await withStoredSecret(
        { type, config: { host: "build" } },
        saved({ host: "build", savePassword: true }, type)
      );
      expect(out.config).toEqual({ host: "build", password: "pw" });
      expect(resolve).toHaveBeenCalledWith("rdp-1", "password", true, undefined, undefined);
    }
  );

  it.each(["ftp", "rdp", "vnc"])(
    "reads nothing for a %s connection with Save credentials off",
    async (type) => {
      const restored = { type, config: { host: "build" } };
      expect(await withStoredSecret(restored, saved({ host: "build" }, type))).toBe(restored);
      expect(
        await withStoredSecret(restored, saved({ host: "build", savePassword: false }, type))
      ).toBe(restored);
      expect(resolve).not.toHaveBeenCalled();
    }
  );

  it("reads nothing for an anonymous FTP login", async () => {
    const restored = { type: "ftp", config: { host: "mirror", anonymous: true } };
    const out = await withStoredSecret(
      restored,
      saved({ host: "mirror", anonymous: true, savePassword: true }, "ftp")
    );
    expect(out).toBe(restored);
    expect(resolve).not.toHaveBeenCalled();
  });
});
