import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import { OS_AUTH_AVAILABLE, OS_AUTH_BIOMETRIC_ENABLED } from "@/test/osAuthFixtures";
import type { OsAuthInfo } from "@/types/credential";
import { useAppStore } from "@/store/appStore";
import { SecuritySettings } from "./SecuritySettings";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return { ...actual, toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } };
});

import { toast } from "@/components/ui";

const mockedToast = vi.mocked(toast);
let backend: FakeBackend;
let container: HTMLDivElement;
let root: Root;
let osAuth: OsAuthInfo;

setupSettingsRegion();

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function setInputValue(id: string, value: string) {
  const input = q(id) as HTMLInputElement;
  input.focus();
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
    input,
    value
  );
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function openDialog() {
  await act(async () => {
    root.render(<SecuritySettings />);
  });
  await act(async () => q("change-master-password-btn")!.click());
}

async function fill(current: string, next: string, confirm: string) {
  await act(async () => {
    setInputValue("change-master-password-current", current);
    setInputValue("change-master-password-input", next);
    setInputValue("change-master-password-confirm-input", confirm);
  });
}

async function submit() {
  await act(async () => q("change-master-password-confirm-btn")!.click());
}

describe("Change master password (#8645)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    osAuth = OS_AUTH_AVAILABLE;
    backend = fakeBackend({
      list_credential_reset_backups: () => [],
      get_os_auth_info: () => osAuth,
      get_credential_store_status: () =>
        useAppStore.getState().credentialStoreStatus ?? { mode: "none", status: "unlocked" },
      list_named_credentials: () => [],
      list_saved_secret_owners: () => [],
      save_settings: () => undefined,
      change_master_password: () => undefined,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows the shared warning, live hint and live mismatch before Change", async () => {
    await openDialog();
    expect(q("change-master-password-warning")?.textContent).toMatch(/cannot be recovered/);
    await fill("oldpass12", "abc", "abx");
    expect(q("change-master-password-hint")?.textContent).toBe(
      "5 more characters needed (at least 8)."
    );
    expect(q("change-master-password-mismatch")?.textContent).toBe("Passwords do not match.");
    const labels = [...q("change-password-dialog")!.querySelectorAll("label")].map(
      (l) => l.textContent
    );
    expect(labels).toEqual([
      "Current master password",
      "New master password",
      "Confirm master password",
    ]);
  });

  it("rates the new master password with the shared strength meter (#9317)", async () => {
    await openDialog();
    await fill("oldpass12", "Password1", "Password1");
    expect(q("change-master-password-strength")?.dataset.strength).toBe("weak");
    await fill("oldpass12", "correct horse battery staple", "");
    expect(q("change-master-password-strength")?.dataset.strength).toBe("strong");
  });

  it("puts a missing current password on its own field", async () => {
    await openDialog();
    await fill("", "newpass123", "newpass123");
    await submit();
    expect(q("change-master-password-current-error")?.textContent).toBe(
      "Enter your current master password."
    );
    expect(backend.callsTo("change_master_password")).toHaveLength(0);
  });

  it("puts a wrong current password on its own field", async () => {
    backend.handle({
      change_master_password: () => {
        throw { kind: "wrongMasterPassword", message: "anything" };
      },
    });
    await openDialog();
    await fill("wrongpass1", "newpass123", "newpass123");
    await submit();
    // The one wording, keyed on the typed kind (#9017).
    expect(q("change-master-password-current-error")?.textContent).toBe(
      "Incorrect master password."
    );
    expect(q("change-master-password-error")).toBeNull();
    expect(mockedToast.success).not.toHaveBeenCalled();
  });

  it("never reads the error text to find a wrong password (#9017)", async () => {
    backend.handle({
      change_master_password: () => {
        throw { kind: "other", message: "Current password is incorrect" };
      },
    });
    await openDialog();
    await fill("wrongpass1", "newpass123", "newpass123");
    await submit();
    expect(q("change-master-password-current-error")).toBeNull();
  });

  it("confirms a plain change when biometric unlock is off", async () => {
    await openDialog();
    expect(q("change-master-password-biometric-note")).toBeNull();
    await fill("oldpass12", "newpass123", "newpass123");
    await submit();
    expect(mockedToast.success).toHaveBeenCalledWith("Master password changed");
    expect(backend.callsTo("enable_biometric_unlock")).toHaveLength(0);
  });

  it("says before the change that Touch ID goes off, then turns it back on", async () => {
    osAuth = OS_AUTH_BIOMETRIC_ENABLED;
    backend.handle({ enable_biometric_unlock: () => OS_AUTH_BIOMETRIC_ENABLED.biometricUnlock });
    await openDialog();
    expect(q("change-master-password-biometric-note")?.textContent).toMatch(
      /turns off unlock with Touch ID/
    );
    await fill("oldpass12", "newpass123", "newpass123");
    await submit();
    expect(backend.callsTo("change_master_password")).toHaveLength(1);
    expect(backend.callsTo("enable_biometric_unlock")).toEqual([{ masterPassword: "newpass123" }]);
    expect(mockedToast.success).toHaveBeenCalledWith(
      "Master password changed. Unlock with Touch ID is still on."
    );
  });

  it("tells the user when Touch ID could not be turned back on", async () => {
    osAuth = OS_AUTH_BIOMETRIC_ENABLED;
    backend.handle({
      enable_biometric_unlock: () => {
        throw { kind: "cancelled", message: "canceled" };
      },
    });
    await openDialog();
    await fill("oldpass12", "newpass123", "newpass123");
    await submit();
    expect(mockedToast.success).not.toHaveBeenCalled();
    expect(mockedToast.info).toHaveBeenCalledWith(
      "Master password changed. Unlock with Touch ID was turned off. Turn it on again in Passwords."
    );
  });
});
