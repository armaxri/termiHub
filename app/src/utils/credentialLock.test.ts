import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/services/api", () => ({ lockCredentialStore: vi.fn() }));
vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      failure(f: ToastFailure) {
        return failureTo(this.error, f);
      },
    },
  };
});

import { lockCredentialStore } from "@/services/api";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import {
  canLockPasswords,
  isMasterPasswordStore,
  lockPasswordsNow,
  openUnlockPasswords,
} from "./credentialLock";

describe("credential lock (#7141)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({ unlockDialogOpen: false });
  });

  it("locks only an unlocked master-password store", () => {
    expect(canLockPasswords({ mode: "master_password", status: "unlocked" })).toBe(true);
    expect(canLockPasswords({ mode: "master_password", status: "locked" })).toBe(false);
    expect(canLockPasswords({ mode: "os_keychain", status: "unlocked" })).toBe(false);
    expect(canLockPasswords(null)).toBe(false);
    expect(isMasterPasswordStore({ mode: "master_password", status: "locked" })).toBe(true);
    expect(isMasterPasswordStore({ mode: "none", status: "unavailable" })).toBe(false);
  });

  it("locks the store without a toast", async () => {
    vi.mocked(lockCredentialStore).mockResolvedValue(undefined);
    await expect(lockPasswordsNow()).resolves.toBe(true);
    expect(lockCredentialStore).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says a failed lock with its reason", async () => {
    vi.mocked(lockCredentialStore).mockRejectedValue(new Error("busy"));
    await expect(lockPasswordsNow()).resolves.toBe(false);
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't lock credential store")
    );
  });

  it("opens the unlock dialog", () => {
    openUnlockPasswords();
    expect(useAppStore.getState().unlockDialogOpen).toBe(true);
  });
});
