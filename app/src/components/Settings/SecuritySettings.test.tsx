import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { inRowActionsSlot } from "@/test/settingsRowActions";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import type { SwitchCredentialStoreResult } from "@/types/credential";
import { OS_AUTH_UNAVAILABLE } from "@/test/osAuthFixtures";
import { useAppStore } from "@/store/appStore";
import { SecuritySettings } from "./SecuritySettings";
import { checkA11y } from "@/test/axe";
import { pressRadioArrow } from "@/test/radioKeyboard";
import { expectedStorageCards, readStorageCards } from "@/test/credentialStorageCards";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  };
});

import { toast } from "@/components/ui";
import { switchStorageTo } from "@/test/storageSwitch";
import { withTooltip } from "@/test/tooltip";

let backend: FakeBackend;
const mockedToast = vi.mocked(toast);

/** A clean switch result that moved and removed nothing. */
const SWITCH_OK: SwitchCredentialStoreResult = {
  status: "success",
  migratedCount: 0,
  failedCount: 0,
  warnings: [],
  removedCount: 0,
  remaining: [],
  rolledBack: false,
};

/** Answers the switch with {@link SWITCH_OK} and the count with `count`. */
function mockSwitchBackend(count: number | Error = 0) {
  backend.handle({
    switch_credential_store: () => SWITCH_OK,
    count_saved_credentials: () => {
      if (count instanceof Error) throw count;
      return count;
    },
  });
}

/** Sets a controlled input's value the way the harness does (React-friendly). */
function setInputValue(input: HTMLInputElement, value: string) {
  input.focus();
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
    input,
    value
  );
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

let container: HTMLDivElement;
let root: Root;

async function render(props: { visibleFields?: Set<string> } = {}) {
  await act(async () => {
    root.render(withTooltip(<SecuritySettings {...props} />));
  });
}

function query(testId: string): Element | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

setupSettingsRegion();

describe("SecuritySettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());

    // What the view reads and writes on mount, unless a test says otherwise.
    backend = fakeBackend({
      list_credential_reset_backups: () => [],
      get_os_auth_info: () => OS_AUTH_UNAVAILABLE,
      get_credential_store_status: () =>
        useAppStore.getState().credentialStoreStatus ?? { mode: "none", status: "unlocked" },
      // Unknown unless a test counts: the confirm then names no number.
      count_saved_credentials: () => {
        throw new Error("not counted in this test");
      },
      list_named_credentials: () => [],
      // Settings ▸ Passwords lists connections with a saved secret (#6965).
      list_saved_secret_owners: () => [],
      list_confirmed_local_commands: () => [],
      interpreters_among: () => [],
      save_settings: () => undefined,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("renders three storage mode radio options", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });

    await render();

    expect(query("storage-mode-master-password")).not.toBeNull();
    expect(query("storage-mode-os-keychain")).not.toBeNull();
    expect(query("storage-mode-none")).not.toBeNull();
  });

  it("switching to os_keychain calls switch_credential_store without a password", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });

    backend.handle({
      switch_credential_store: () => ({
        status: "success",
        migratedCount: 0,
        failedCount: 0,
        warnings: [],
        removedCount: 0,
        remaining: [],
        rolledBack: false,
      }),
    });

    await render();

    await switchStorageTo(container, "storage-mode-os-keychain");

    // No master-password setup dialog for the OS keychain mode, and no
    // confirmation: nothing is saved without storage, so nothing moves (#5837).
    expect(query("master-password-setup")).toBeNull();
    expect(query("confirm-switch-dialog")).toBeNull();

    const switchCalls = backend.callsTo("switch_credential_store");
    expect(switchCalls.length).toBeGreaterThan(0);
    // The new mode is passed and no password is sent.
    const args = switchCalls[0];
    expect(args).toMatchObject({ newMode: "os_keychain", masterPassword: null });
  });

  it("shows auto-lock dropdown only when mode is master_password", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });

    await render();

    expect(query("auto-lock-timeout")).not.toBeNull();
  });

  it("says when the OS keychain cannot be reached and offers a master password (#6964)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "os_keychain", status: "unavailable" },
    });

    await render();

    const notice = query("os-keychain-unavailable");
    // Its failure line is the alert, with the failure glyph (#8616).
    const line = notice?.querySelector('.ui-inline-status[data-kind="error"]');
    expect(line?.getAttribute("role")).toBe("alert");
    expect(line?.querySelector("svg")).not.toBeNull();
    expect(notice?.textContent).toContain("termiHub can't reach the Secret Service keyring");
    await act(async () => {
      (query("os-keychain-unavailable-use-master-password") as HTMLButtonElement).click();
    });
    // The master-password setup opens in its place.
    expect(query("master-password-setup")).not.toBeNull();
    expect(query("os-keychain-unavailable")).toBeNull();
  });

  it("shows no keychain notice while the OS keychain answers", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "os_keychain", status: "unlocked" },
    });

    await render();

    expect(query("os-keychain-unavailable")).toBeNull();
  });

  describe("portable copy on the system store (#7200)", () => {
    it("warns that passwords stay on this computer and offers Master password", async () => {
      useAppStore.setState({
        isPortableMode: true,
        credentialStoreStatus: { mode: "os_keychain", status: "unlocked" },
      });

      await render();

      const notice = query("portable-system-store-notice");
      expect(notice?.textContent).toContain(
        "its passwords are in the Secret Service keyring, so they stay on this computer"
      );
      expect(notice?.textContent).not.toMatch(/OS keychain/i);
      // The card says it too, and Master password carries the badge.
      expect(query("storage-mode-os-keychain-note")).not.toBeNull();
      expect(query("storage-mode-master-password-badge")?.textContent).toBe("Recommended");
      expect(query("storage-mode-os-keychain-badge")).toBeNull();

      await act(async () => {
        (query("portable-system-store-use-master-password") as HTMLButtonElement).click();
      });
      // The master-password setup opens in its place, the same switch as elsewhere.
      expect(query("master-password-setup")).not.toBeNull();
      expect(query("portable-system-store-notice")).toBeNull();
    });

    it("shows no warning once the store is Master password", async () => {
      useAppStore.setState({
        isPortableMode: true,
        credentialStoreStatus: { mode: "master_password", status: "unlocked" },
      });

      await render();

      expect(query("portable-system-store-notice")).toBeNull();
    });

    it("leaves the unreachable-store notice alone, without a second warning", async () => {
      useAppStore.setState({
        isPortableMode: true,
        credentialStoreStatus: { mode: "os_keychain", status: "unavailable" },
      });

      await render();

      expect(query("os-keychain-unavailable")).not.toBeNull();
      expect(query("portable-system-store-notice")).toBeNull();
    });

    it("shows no warning on an installed copy", async () => {
      useAppStore.setState({
        isPortableMode: false,
        credentialStoreStatus: { mode: "os_keychain", status: "unlocked" },
      });

      await render();

      expect(query("portable-system-store-notice")).toBeNull();
      expect(query("storage-mode-os-keychain-note")).toBeNull();
      expect(query("storage-mode-os-keychain-badge")?.textContent).toBe("Recommended");
    });
  });

  it("hides auto-lock dropdown when mode is not master_password", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });

    await render();

    expect(query("auto-lock-timeout")).toBeNull();
  });

  it("shows change master password button only in master_password mode", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });

    await render();

    expect(query("change-master-password-btn")).not.toBeNull();
    // Passwords places its row buttons in the shared actions slot (#8056).
    for (const id of ["change-master-password-btn", "password-lock-now-btn"]) {
      expect(inRowActionsSlot(query(id)), id).toBe(true);
    }
  });

  it("offers the new master-password setup, not the options, right after a reset (#9017)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unavailable" },
    });
    backend.handle({ set_up_master_password: () => null });

    await render();

    expect(query("master-password-set-up")).not.toBeNull();
    expect(query("change-master-password-btn")).toBeNull();
    // No "Unlocked" lock line for a store that does not exist yet.
    expect(query("password-lock-state")).toBeNull();
  });

  it("offers to restore the passwords a reset kept (#9017)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    backend.handle({
      list_credential_reset_backups: () => [
        { name: "credentials.enc.reset-20261215T101500Z", resetAt: "2026-12-15T10:15:00+00:00" },
      ],
    });

    await render();

    expect(query("reset-backup-restore-btn")).not.toBeNull();
  });

  it("hides change master password button in non-master_password mode", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });

    await render();

    expect(query("change-master-password-btn")).toBeNull();
  });

  it("change-password dialog exposes stable testids for the harness", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });

    await render();
    const btn = query("change-master-password-btn") as HTMLElement;
    await act(async () => {
      btn.click();
    });

    expect(query("change-master-password-current")).not.toBeNull();
    expect(query("change-master-password-input")).not.toBeNull();
    expect(query("change-master-password-confirm-input")).not.toBeNull();
    expect(query("change-master-password-confirm-btn")).not.toBeNull();
  });

  it("switch-to-none confirm dialog exposes a stable confirm testid", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });

    await render();
    await switchStorageTo(container, "storage-mode-none");

    expect(query("confirm-switch-dialog")).not.toBeNull();
    expect(query("confirm-switch-confirm-btn")).not.toBeNull();
  });

  it("activating master password mode calls only switch_credential_store, not setup_master_password", async () => {
    // Regression test: previously setupMasterPassword was called before switchCredentialStore,
    // which failed with "Credential store is not in master password mode" because the backend
    // hadn't been switched yet. switchCredentialStore handles setup internally.
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });

    backend.handle({
      switch_credential_store: () => ({
        status: "success",
        migratedCount: 0,
        failedCount: 0,
        warnings: [],
        removedCount: 0,
        remaining: [],
        rolledBack: false,
      }),
    });

    await render();

    // Click the master password option to open the setup dialog
    await switchStorageTo(container, "storage-mode-master-password");

    expect(query("master-password-setup")).not.toBeNull();

    // Fill in matching passwords via the stable testids the test harness drives.
    const setValue = (testId: string, value: string) => {
      const input = query(testId) as HTMLInputElement;
      input.focus();
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
        input,
        value
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      setValue("master-password-input", "strongpass1");
      setValue("master-password-confirm-input", "strongpass1");
    });
    // The shared strength meter rates the new master password (#9317).
    expect(query("master-password-strength")?.getAttribute("data-strength")).toBe("weak");

    // Click Confirm
    const confirmBtn = query("master-password-confirm-btn") as HTMLElement;
    await act(async () => {
      confirmBtn.click();
    });

    // setup_master_password must NOT have been called
    expect(backend.calls.map((c) => c.command)).not.toContain("setup_master_password");

    // switch_credential_store must have been called with the password
    const switchCalls = backend.callsTo("switch_credential_store");
    expect(switchCalls.length).toBeGreaterThan(0);
  });

  it("confirms a successful store switch once, inline, without a toast (#5629)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });

    backend.handle({
      switch_credential_store: () => ({
        status: "success",
        migratedCount: 2,
        failedCount: 0,
        warnings: [],
        removedCount: 0,
        remaining: [],
        rolledBack: false,
      }),
    });

    await render();

    await switchStorageTo(container, "storage-mode-none");

    const confirmBtn = query("confirm-switch-confirm-btn") as HTMLElement;
    await act(async () => {
      confirmBtn.click();
    });

    expect(query("migration-result")).not.toBeNull();
    expect(container.textContent?.match(/Stopped saving passwords/g)).toHaveLength(1);
    expect(mockedToast.success).not.toHaveBeenCalled();
    expect(mockedToast.info).not.toHaveBeenCalled();
  });

  it("shows a failed store switch inline in the confirm, without a toast (#5629)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });

    backend.handle({
      switch_credential_store: () => {
        throw new Error("switch boom");
      },
    });

    await render();

    await switchStorageTo(container, "storage-mode-none");

    const confirmBtn = query("confirm-switch-confirm-btn") as HTMLElement;
    await act(async () => {
      confirmBtn.click();
    });

    const dialog = query("confirm-switch-dialog") as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("switch boom");
    expect(mockedToast.error).not.toHaveBeenCalled();
    expect(mockedToast.success).not.toHaveBeenCalled();
  });

  it("shows a success toast after changing the master password", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });

    backend.handle({
      change_master_password: () => undefined,
    });

    await render();

    const btn = query("change-master-password-btn") as HTMLElement;
    await act(async () => {
      btn.click();
    });

    await act(async () => {
      setInputValue(query("change-master-password-current") as HTMLInputElement, "oldpass12");
      setInputValue(query("change-master-password-input") as HTMLInputElement, "newpass123");
      setInputValue(
        query("change-master-password-confirm-input") as HTMLInputElement,
        "newpass123"
      );
    });

    const confirmBtn = query("change-master-password-confirm-btn") as HTMLElement;
    await act(async () => {
      confirmBtn.click();
    });

    expect(mockedToast.success).toHaveBeenCalled();
  });

  it("triggers the unlock flow when Change master password is clicked while locked", async () => {
    // Change_master_password requires an unlocked store. When locked, the
    // change-password button must route through the unlock flow instead of opening a
    // dialog that dead-ends on a raw "Store is locked" error.
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "locked" },
    });

    // requestUnlock never resolves here so we can assert it was invoked and that the
    // change dialog does NOT open before the store is unlocked.
    const requestUnlock = vi.fn(() => new Promise<boolean>(() => {}));
    useAppStore.setState({ requestUnlock });

    await render();

    const btn = query("change-master-password-btn") as HTMLElement;
    await act(async () => {
      btn.click();
    });

    expect(requestUnlock).toHaveBeenCalledTimes(1);
    // The change-password dialog stays closed until the store is unlocked.
    expect(query("change-password-dialog")).toBeNull();
  });

  it("opens the change-password dialog after a successful unlock while locked", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "locked" },
    });

    const requestUnlock = vi.fn(() => Promise.resolve(true));
    useAppStore.setState({ requestUnlock });

    await render();

    const btn = query("change-master-password-btn") as HTMLElement;
    await act(async () => {
      btn.click();
    });

    expect(requestUnlock).toHaveBeenCalledTimes(1);
    // Unlock succeeded, so the change-password dialog is now available.
    expect(query("change-password-dialog")).not.toBeNull();
  });

  it("does not open the change-password dialog if the unlock is cancelled while locked", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "locked" },
    });

    const requestUnlock = vi.fn(() => Promise.resolve(false));
    useAppStore.setState({ requestUnlock });

    await render();

    const btn = query("change-master-password-btn") as HTMLElement;
    await act(async () => {
      btn.click();
    });

    expect(requestUnlock).toHaveBeenCalledTimes(1);
    expect(query("change-password-dialog")).toBeNull();
  });

  // --- #1360: switching away from an existing master-password store is gated ---

  it("routes a switch away from master_password through requestUnlock while locked", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "locked" },
    });
    // Never resolves: lets us assert requestUnlock ran and the confirm did NOT open.
    const requestUnlock = vi.fn(() => new Promise<boolean>(() => {}));
    useAppStore.setState({ requestUnlock });

    await render();

    await switchStorageTo(container, "storage-mode-none");

    expect(requestUnlock).toHaveBeenCalledTimes(1);
    // The switch confirm stays closed until the store is unlocked.
    expect(query("confirm-switch-dialog")).toBeNull();
  });

  it("opens the switch confirm after a successful unlock when leaving master_password", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "locked" },
    });
    const requestUnlock = vi.fn(() => Promise.resolve(true));
    useAppStore.setState({ requestUnlock });

    await render();

    await switchStorageTo(container, "storage-mode-none");

    expect(requestUnlock).toHaveBeenCalledTimes(1);
    expect(query("confirm-switch-dialog")).not.toBeNull();
  });

  it("does not open the switch confirm if the unlock is cancelled", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "locked" },
    });
    const requestUnlock = vi.fn(() => Promise.resolve(false));
    useAppStore.setState({ requestUnlock });

    await render();

    await switchStorageTo(container, "storage-mode-none");

    expect(requestUnlock).toHaveBeenCalledTimes(1);
    expect(query("confirm-switch-dialog")).toBeNull();
  });

  it("does not gate a switch when the master-password store is already unlocked", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    const requestUnlock = vi.fn(() => Promise.resolve(true));
    useAppStore.setState({ requestUnlock });

    await render();

    await switchStorageTo(container, "storage-mode-none");

    expect(requestUnlock).not.toHaveBeenCalled();
    expect(query("confirm-switch-dialog")).not.toBeNull();
  });

  it("uses strengthened, irreversible copy in the switch-to-none confirm", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });

    await render();

    await switchStorageTo(container, "storage-mode-none");

    const dialog = query("confirm-switch-dialog") as HTMLElement;
    expect(dialog.textContent).toMatch(/permanently/i);
    expect(dialog.textContent).toMatch(/cannot be undone/i);
  });

  it("keeps the wrong-password change failure inline (no success toast, dialog stays open)", async () => {
    // Per the audit, the wrong-current-password case stays an inline field error
    // (not a toast); only the success path is promoted to a toast.
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });

    backend.handle({
      change_master_password: () => {
        throw { kind: "wrongMasterPassword", message: "Incorrect master password." };
      },
    });

    await render();

    const btn = query("change-master-password-btn") as HTMLElement;
    await act(async () => {
      btn.click();
    });

    await act(async () => {
      setInputValue(query("change-master-password-current") as HTMLInputElement, "wrongpass1");
      setInputValue(query("change-master-password-input") as HTMLInputElement, "newpass123");
      setInputValue(
        query("change-master-password-confirm-input") as HTMLInputElement,
        "newpass123"
      );
    });

    const confirmBtn = query("change-master-password-confirm-btn") as HTMLElement;
    await act(async () => {
      confirmBtn.click();
    });

    expect(mockedToast.success).not.toHaveBeenCalled();
    // The inline error still surfaces the wrong-password feedback; dialog stays open.
    expect(query("change-password-dialog")).not.toBeNull();
  });

  it("no longer shows the local-programs switch or the trust lists (#6677)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    await render();

    expect(query("security-credential-storage-title")).not.toBeNull();
    expect(query("workflow-local-process-toggle")).toBeNull();
    expect(query("confirmed-commands")).toBeNull();
    expect(query("imported-confirmations")).toBeNull();
  });

  // #5629: each switch confirmation names its action and says what happens to
  // the saved credentials and the master-password vault.
  describe("switch confirmation copy (#5629)", () => {
    async function openSwitch(from: "master_password" | "os_keychain" | "none", to: string) {
      useAppStore.setState({ credentialStoreStatus: { mode: from, status: "unlocked" } });
      await render();
      await switchStorageTo(container, to);
    }

    it("names the move to the OS Keychain and says the vault is kept", async () => {
      await openSwitch("master_password", "storage-mode-os-keychain");
      const dialog = query("confirm-switch-dialog") as HTMLElement;
      const title = dialog.querySelector("h4")!.textContent;
      expect(title).toBe("Move saved passwords to the Secret Service keyring?");
      expect(query("confirm-switch-confirm-btn")!.textContent).toBe(
        "Move to Secret Service keyring"
      );
      expect(dialog.textContent).toMatch(
        /The copies under your master password stay on this computer/
      );
      // One name for the target: never "OS credential store".
      expect(dialog.textContent).not.toMatch(/credential store/i);
      expect(dialog.textContent).not.toMatch(/\bConfirm\b/);
    });

    it("switches at once when no storage was used before: nothing is moved (#5837)", async () => {
      mockSwitchBackend();
      await openSwitch("none", "storage-mode-os-keychain");
      expect(query("confirm-switch-dialog")).toBeNull();
      expect(invoke).toHaveBeenCalledWith(
        "switch_credential_store",
        expect.objectContaining({ newMode: "os_keychain" })
      );
    });

    it("names the delete when turning storage off, as a danger action", async () => {
      await openSwitch("os_keychain", "storage-mode-none");
      const dialog = query("confirm-switch-dialog") as HTMLElement;
      expect(dialog.querySelector("h4")!.textContent).toBe("Stop saving passwords?");
      const btn = query("confirm-switch-confirm-btn")!;
      expect(btn.textContent).toBe("Delete saved passwords");
      expect(btn.classList.contains("ui-btn--danger")).toBe(true);
      expect(dialog.textContent).toMatch(/saved password in the Secret Service keyring/);
    });

    it("names the move into Master password and keeps the keychain copies", async () => {
      await openSwitch("os_keychain", "storage-mode-master-password");
      const form = query("master-password-setup") as HTMLElement;
      expect(form.querySelector("h4")!.textContent).toBe("Move saved passwords to Master password");
      expect(form.textContent).toMatch(/copies in the Secret Service keyring are left in place/);
      expect(query("master-password-confirm-btn")!.textContent).toBe("Move to Master password");
    });

    it("names turning the master password on from no storage", async () => {
      await openSwitch("none", "storage-mode-master-password");
      const form = query("master-password-setup") as HTMLElement;
      expect(form.querySelector("h4")!.textContent).toBe("Set master password");
      expect(query("master-password-confirm-btn")!.textContent).toBe("Turn on master password");
    });
  });

  // #2839: the switch flow must distinguish a clean migration from a partial or
  // failed one using the backend's structured `status`, never the warnings.
  describe("migration status", () => {
    async function switchFromMasterPasswordToKeychain(result: SwitchCredentialStoreResult) {
      useAppStore.setState({
        credentialStoreStatus: { mode: "master_password", status: "unlocked" },
      });
      backend.handle({
        switch_credential_store: () => result,
      });
      await render();
      await switchStorageTo(container, "storage-mode-os-keychain");
      await act(async () => {
        (query("confirm-switch-confirm-btn") as HTMLElement).click();
      });
    }

    const base = { removedCount: 0, remaining: [], rolledBack: false };

    it("reports a clean success inline only, with no warnings", async () => {
      await switchFromMasterPasswordToKeychain({
        ...base,
        status: "success",
        migratedCount: 3,
        failedCount: 0,
        warnings: [],
      });

      const panel = query("migration-result") as HTMLElement;
      expect(panel.dataset.status).toBe("success");
      expect(panel.textContent).toBe(
        "Moved 3 saved passwords to the Secret Service keyring. The copies under your master password are kept."
      );
      expect(query("migration-warnings")).toBeNull();
      expect(mockedToast.success).not.toHaveBeenCalled();
      expect(mockedToast.info).not.toHaveBeenCalled();
      expect(mockedToast.error).not.toHaveBeenCalled();
    });

    it("reports a partial migration as informational and lists what failed", async () => {
      await switchFromMasterPasswordToKeychain({
        ...base,
        status: "partial",
        migratedCount: 2,
        failedCount: 1,
        warnings: ["Failed to migrate conn-1:password: denied"],
      });

      const panel = query("migration-result") as HTMLElement;
      expect(panel.dataset.status).toBe("partial");
      expect(panel.textContent).toContain(
        "Moved 2 of 3 saved passwords to the Secret Service keyring"
      );
      expect(panel.textContent).toContain("1 saved password could not be moved");
      expect(panel.textContent).toContain("stay in termiHub (Master password)");
      expect(panel.textContent).not.toContain("successfully");
      expect(query("migration-warnings")?.textContent).toContain("conn-1:password");
      expect(mockedToast.info).not.toHaveBeenCalled();
      expect(mockedToast.success).not.toHaveBeenCalled();
      expect(mockedToast.error).not.toHaveBeenCalled();
    });

    it("reports a rolled-back total failure as 'switch failed, nothing changed'", async () => {
      await switchFromMasterPasswordToKeychain({
        ...base,
        rolledBack: true,
        status: "failed",
        migratedCount: 0,
        failedCount: 2,
        warnings: ["Failed to migrate a:password: denied", "Failed to migrate b:password: denied"],
      });

      const panel = query("migration-result") as HTMLElement;
      expect(panel.dataset.status).toBe("failed");
      expect(panel.getAttribute("role")).toBe("alert");
      expect(panel.textContent).toContain("Nothing changed");
      expect(panel.textContent).toContain("none of your 2 saved passwords could be moved");
      expect(panel.textContent).toContain("They stay in termiHub (Master password)");
      expect(panel.textContent).not.toContain("Moved");
      expect(query("migration-warnings")?.querySelectorAll("li")).toHaveLength(2);
      expect(mockedToast.error).not.toHaveBeenCalled();
      expect(mockedToast.success).not.toHaveBeenCalled();
    });

    async function switchFromMasterPasswordToNone(result: SwitchCredentialStoreResult) {
      useAppStore.setState({
        credentialStoreStatus: { mode: "master_password", status: "unlocked" },
      });
      backend.handle({
        switch_credential_store: () => result,
      });
      await render();
      await switchStorageTo(container, "storage-mode-none");
      await act(async () => {
        (query("confirm-switch-confirm-btn") as HTMLElement).click();
      });
    }

    it("reports a switch to none as removed, never migrated", async () => {
      await switchFromMasterPasswordToNone({
        ...base,
        status: "success",
        migratedCount: 0,
        removedCount: 3,
        failedCount: 0,
        warnings: [],
      });

      const panel = query("migration-result") as HTMLElement;
      expect(panel.dataset.status).toBe("success");
      expect(panel.textContent).not.toContain("Moved");
      expect(query("migration-remaining")).toBeNull();
      expect(panel.textContent).toBe("Stopped saving passwords. 3 saved passwords removed.");
      expect(panel.textContent).not.toContain("None");
      expect(mockedToast.success).not.toHaveBeenCalled();
    });

    it("lists the entries a switch to none could not remove", async () => {
      await switchFromMasterPasswordToNone({
        ...base,
        status: "partial",
        migratedCount: 0,
        removedCount: 2,
        failedCount: 1,
        remaining: ["conn-9:password"],
        warnings: ["Failed to remove conn-9:password: disk full"],
      });

      const panel = query("migration-result") as HTMLElement;
      expect(panel.dataset.status).toBe("partial");
      expect(panel.textContent).toContain("2 of 3 saved passwords removed");
      expect(panel.textContent).toContain(
        "1 saved password could not be removed from termiHub (Master password)"
      );
      expect(panel.textContent).toContain("Still saved in termiHub (Master password):");
      const remaining = query("migration-remaining");
      expect(remaining?.querySelectorAll("li")).toHaveLength(1);
      expect(remaining?.textContent).toContain("conn-9:password");
      expect(mockedToast.info).not.toHaveBeenCalled();
    });

    it("reports a switch to none that removed nothing as rolled back", async () => {
      await switchFromMasterPasswordToNone({
        ...base,
        rolledBack: true,
        status: "failed",
        migratedCount: 0,
        removedCount: 0,
        failedCount: 1,
        remaining: ["conn-9:password"],
        warnings: ["Failed to remove conn-9:password: disk full"],
      });

      const panel = query("migration-result") as HTMLElement;
      expect(panel.textContent).toContain("Nothing changed");
      expect(panel.textContent).toContain("none of your 1 saved password could be removed");
      expect(query("migration-remaining")?.textContent).toContain("conn-9:password");
      expect(mockedToast.error).not.toHaveBeenCalled();
    });
  });

  describe("storage-mode selector semantics", () => {
    it("shows the chooser's options: same order, names, descriptions, badge (#5553)", async () => {
      await render();
      const cards = readStorageCards(query("storage-mode-group")!);
      expect(cards).toEqual(expectedStorageCards());
      expect(cards[0]).toMatchObject({ label: "Secret Service keyring", badge: "Recommended" });
      expect(query("storage-mode-os-keychain-badge")?.textContent).toBe("Recommended");
    });

    beforeEach(() => {
      useAppStore.setState({
        credentialStoreStatus: { mode: "none", status: "unlocked" },
      });
    });

    it("marks each card with a radio mark and its own icon, like the chooser (#5560)", async () => {
      await render();
      const group = query("storage-mode-group")!;
      const cards = Array.from(group.querySelectorAll(".ui-radio-card"));
      expect(cards).toHaveLength(3);
      for (const card of cards) {
        expect(card.querySelector(".ui-radio-card__mark")?.getAttribute("aria-hidden")).toBe(
          "true"
        );
      }
      expect(readStorageCards(group).map((c) => c.icon)).toEqual([
        "os_keychain",
        "master_password",
        "none",
      ]);
    });

    it("calls out that the master password cannot be recovered (#5560)", async () => {
      await render();
      await switchStorageTo(container, "storage-mode-master-password");
      const warning = query("master-password-warning")!;
      expect(warning.getAttribute("role")).toBe("note");
      expect(warning.textContent).toBe(
        "Your master password cannot be recovered if you forget it."
      );
      expect(query("master-password-setup")!.contains(warning)).toBe(true);
    });

    it("is a named radiogroup that owns radios (not aria-pressed toggles)", async () => {
      await render();
      const group = query("storage-mode-group") as HTMLElement;
      expect(group.getAttribute("role")).toBe("radiogroup");
      expect(group.getAttribute("aria-label")).toBe("Storage mode");
      for (const id of ["storage-mode-master-password", "storage-mode-os-keychain"]) {
        const el = query(id) as HTMLElement;
        expect(el.getAttribute("role")).toBe("radio");
        expect(el.hasAttribute("aria-pressed")).toBe(false);
        expect(el.getAttribute("aria-checked")).toBe("false");
      }
      expect(query("storage-mode-none")?.getAttribute("aria-checked")).toBe("true");
    });

    const invokedCommands = () => vi.mocked(invoke).mock.calls.map(([cmd]) => cmd);

    // #9432: Radix selects as the arrow keys move, so arrowing through the
    // cards to hear them must not act on any of them. Only the switch button does.
    it("only picks a card with the arrow keys; the switch button starts the switch", async () => {
      mockSwitchBackend();
      await render();
      // Shared order (#5553): OS Keychain, Master password, None.
      const keychain = query("storage-mode-os-keychain") as HTMLElement;
      act(() => keychain.focus());
      await pressRadioArrow(keychain, "ArrowDown");
      expect(document.activeElement).toBe(query("storage-mode-master-password"));
      expect(query("storage-mode-master-password")?.getAttribute("aria-checked")).toBe("true");
      // Arrowing onto Master password opens no set-up form.
      expect(query("master-password-setup")).toBeNull();
      await pressRadioArrow(document.activeElement as HTMLElement, "ArrowUp");
      expect(document.activeElement).toBe(keychain);
      // Nothing is saved without storage, yet the switch still waits for the button.
      expect(invokedCommands()).not.toContain("switch_credential_store");
      expect(query("confirm-switch-dialog")).toBeNull();

      const button = query("storage-mode-switch-btn") as HTMLElement;
      expect(button.textContent).toBe("Switch to Secret Service keyring…");
      await act(async () => {
        button.click();
      });
      const switches = vi
        .mocked(invoke)
        .mock.calls.filter(([cmd]) => cmd === "switch_credential_store");
      expect(switches).toHaveLength(1);
      expect(switches[0][1]).toMatchObject({ newMode: "os_keychain" });
    });

    it("never switches to 'Don't save passwords' on an arrow key alone", async () => {
      mockSwitchBackend();
      useAppStore.setState({ credentialStoreStatus: { mode: "os_keychain", status: "unlocked" } });
      await render();
      const masterPassword = query("storage-mode-master-password") as HTMLElement;
      act(() => masterPassword.focus());
      await pressRadioArrow(masterPassword, "ArrowDown");
      expect(query("storage-mode-none")?.getAttribute("aria-checked")).toBe("true");
      expect(invokedCommands()).not.toContain("switch_credential_store");
      expect(invokedCommands()).not.toContain("count_saved_credentials");
      expect(query("confirm-switch-dialog")).toBeNull();
      expect(query("storage-mode-switch-btn")?.textContent).toBe("Stop saving passwords…");
    });

    it("never asks to unlock a locked master password on an arrow key alone", async () => {
      const requestUnlock = vi.fn(() => Promise.resolve(true));
      useAppStore.setState({
        credentialStoreStatus: { mode: "master_password", status: "locked" },
        requestUnlock,
      });
      await render();
      const masterPassword = query("storage-mode-master-password") as HTMLElement;
      act(() => masterPassword.focus());
      await pressRadioArrow(masterPassword, "ArrowUp");
      await pressRadioArrow(document.activeElement as HTMLElement, "ArrowDown");
      await pressRadioArrow(document.activeElement as HTMLElement, "ArrowDown");
      expect(requestUnlock).not.toHaveBeenCalled();
      expect(query("confirm-switch-dialog")).toBeNull();
    });

    it("shows no switch button while the chosen card is the current storage", async () => {
      await render();
      expect(query("storage-mode-switch-btn")).toBeNull();
      await act(async () => {
        (query("storage-mode-os-keychain") as HTMLElement).click();
      });
      expect(query("storage-mode-switch-btn")).not.toBeNull();
      await act(async () => {
        (query("storage-mode-none") as HTMLElement).click();
      });
      expect(query("storage-mode-switch-btn")).toBeNull();
    });

    it("puts the cards back on the current storage when a switch is cancelled", async () => {
      useAppStore.setState({ credentialStoreStatus: { mode: "none", status: "unlocked" } });
      await render();
      await switchStorageTo(container, "storage-mode-master-password");
      expect(query("master-password-setup")).not.toBeNull();
      await act(async () => {
        Array.from(query("master-password-setup")!.querySelectorAll("button"))
          .find((b) => b.textContent === "Cancel")!
          .click();
      });
      expect(query("master-password-setup")).toBeNull();
      expect(query("storage-mode-none")?.getAttribute("aria-checked")).toBe("true");
      expect(query("storage-mode-switch-btn")).toBeNull();
    });

    it("has no a11y violations", async () => {
      await render({ visibleFields: new Set(["credentialStorageMode"]) });
      expect(await checkA11y(container)).toHaveNoViolations();
    });
  });
  describe("before any storage choice (#6695)", () => {
    const NOT_CHOSEN = { mode: "none", status: "unlocked", storageChosen: false } as const;

    it("selects no card, so 'Don't save passwords' is not shown as the choice", async () => {
      useAppStore.setState({ credentialStoreStatus: NOT_CHOSEN });
      await render();
      for (const id of [
        "storage-mode-os-keychain",
        "storage-mode-master-password",
        "storage-mode-none",
      ]) {
        expect(query(id)?.getAttribute("aria-checked")).toBe("false");
      }
      expect(query("storage-mode-not-chosen")?.textContent).toContain("Not chosen yet.");
    });

    it("records 'Don't save passwords' as the choice when picked, keeping storage off", async () => {
      useAppStore.setState({ credentialStoreStatus: NOT_CHOSEN });
      backend.handle({
        mark_credential_storage_chosen: () => ({
          mode: "none",
          status: "unlocked",
          storageChosen: true,
        }),
      });
      await render();
      await switchStorageTo(container, "storage-mode-none");
      expect(backend.callsTo("mark_credential_storage_chosen")).toHaveLength(1);
      expect(backend.callsTo("switch_credential_store")).toHaveLength(0);
      expect(query("storage-mode-none")?.getAttribute("aria-checked")).toBe("true");
      expect(query("storage-mode-not-chosen")).toBeNull();
    });

    it("shows the deliberate choice once it was made", async () => {
      useAppStore.setState({
        credentialStoreStatus: { mode: "none", status: "unlocked", storageChosen: true },
      });
      await render();
      expect(query("storage-mode-none")?.getAttribute("aria-checked")).toBe("true");
      expect(query("storage-mode-not-chosen")).toBeNull();
    });
  });
});
