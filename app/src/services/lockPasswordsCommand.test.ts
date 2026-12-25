import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/utils/credentialLock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/credentialLock")>()),
  lockPasswordsNow: vi.fn().mockResolvedValue(true),
}));

import { useAppStore } from "@/store/appStore";
import type { CredentialStoreStatusInfo } from "@/types/credential";
import { lockPasswordsNow } from "@/utils/credentialLock";
import { buildCommands } from "./commands";
import { CONTEXT_COMMANDS } from "./contextCommands";
import { clearOverrides, getActionAccelerator } from "./keybindings";

function lockCommand(status: CredentialStoreStatusInfo | null) {
  useAppStore.setState({ credentialStoreStatus: status });
  return buildCommands().find((c) => c.id === "lock-passwords");
}

describe('"Lock passwords" palette command (#7141)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearOverrides();
  });

  it("ships unbound", () => {
    expect(getActionAccelerator("lock-passwords")).toBeNull();
  });

  it("is listed and runs while a master-password store is unlocked", () => {
    const command = lockCommand({ mode: "master_password", status: "unlocked" });
    expect(command?.label).toBe("Lock saved passwords");
    expect(command?.available).toBe(true);
    command!.run();
    expect(lockPasswordsNow).toHaveBeenCalledTimes(1);
  });

  it("is listed but unavailable while the store is locked", () => {
    const command = lockCommand({ mode: "master_password", status: "locked" });
    expect(command?.available).toBe(false);
    expect(command?.unavailableReason).toBe("Saved passwords are locked");
    CONTEXT_COMMANDS["lock-passwords"].run();
    expect(lockPasswordsNow).not.toHaveBeenCalled();
  });

  it("is not listed for the keychain or no storage", () => {
    expect(lockCommand({ mode: "os_keychain", status: "unlocked" })).toBeUndefined();
    expect(lockCommand({ mode: "none", status: "unavailable" })).toBeUndefined();
    expect(lockCommand(null)).toBeUndefined();
  });
});
