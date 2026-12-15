import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/utils/credentialLock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/credentialLock")>()),
  lockPasswordsNow: vi.fn().mockResolvedValue(true),
  openUnlockPasswords: vi.fn(),
}));

import { useAppStore } from "@/store/appStore";
import type { CredentialStoreStatusInfo } from "@/types/credential";
import { lockPasswordsNow, openUnlockPasswords } from "@/utils/credentialLock";
import { PasswordLockState, lockStateText } from "./PasswordLockState";
import { checkA11y } from "@/test/axe";

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(status: CredentialStoreStatusInfo | null, autoLockMinutes = 15) {
  act(() => useAppStore.setState({ credentialStoreStatus: status }));
  act(() => root.render(<PasswordLockState autoLockMinutes={autoLockMinutes} />));
}

describe("PasswordLockState (#7141)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("says the store is unlocked, when it locks itself, and offers Lock now", async () => {
    render({ mode: "master_password", status: "unlocked" });
    expect(q("password-lock-state")?.dataset.state).toBe("unlocked");
    expect(q("password-lock-state-text")?.textContent).toBe("Unlocked · locks after 15 min idle");
    expect(q("password-unlock-btn")).toBeNull();
    act(() => q("password-lock-now-btn")!.click());
    expect(lockPasswordsNow).toHaveBeenCalledTimes(1);
    await checkA11y(container);
  });

  it("says the store is locked and offers Unlock…", () => {
    render({ mode: "master_password", status: "locked" });
    expect(q("password-lock-state")?.dataset.state).toBe("locked");
    expect(q("password-lock-state-text")?.textContent).toBe("Locked");
    expect(q("password-lock-now-btn")).toBeNull();
    act(() => q("password-unlock-btn")!.click());
    expect(openUnlockPasswords).toHaveBeenCalledTimes(1);
  });

  it("shows nothing for the keychain or no storage", () => {
    render({ mode: "os_keychain", status: "unlocked" });
    expect(q("password-lock-state")).toBeNull();
    render({ mode: "none", status: "unavailable" });
    expect(q("password-lock-state")).toBeNull();
  });

  it("words the auto-lock timeout", () => {
    expect(lockStateText(false, 5)).toBe("Unlocked · locks after 5 min idle");
    expect(lockStateText(false, 60)).toBe("Unlocked · locks after 1 hour idle");
    expect(lockStateText(false, 0)).toBe("Unlocked · doesn't lock by itself");
    expect(lockStateText(true, 0)).toBe("Locked");
  });
});
