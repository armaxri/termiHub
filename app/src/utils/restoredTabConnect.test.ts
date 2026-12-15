import { describe, expect, it, vi, beforeEach } from "vitest";
import type { SavedConnection } from "@/types/connection";

const resolve = vi.hoisted(() => vi.fn());
vi.mock("@/utils/resolveConnectionCredential", () => ({ resolveConnectionCredential: resolve }));

import { withStoredSecret } from "./restoredTabConnect";

const config = { type: "rdp", config: { host: "build" } };
const saved = (cfg: Record<string, unknown>): SavedConnection =>
  ({
    id: "rdp-1",
    name: "Build",
    config: { type: "rdp", config: cfg },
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
});
