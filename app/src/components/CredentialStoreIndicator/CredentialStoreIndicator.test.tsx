import { tooltipOf, withTooltip } from "@/test/tooltip";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { CredentialStoreIndicator } from "./CredentialStoreIndicator";
import { CredentialStoreStatusInfo } from "@/types/credential";
import { openMenu } from "@/test/automationRowMenu";
import {
  __emitSettingsViewForTest,
  DEFAULT_SETTINGS_VIEW,
  stopSettingsSubscription,
} from "@/store/settingsBridge";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(vi.fn()),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(),
}));

vi.mock("@/services/api", () => ({
  lockCredentialStore: vi.fn(),
}));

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
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";

const mockedLock = vi.mocked(lockCredentialStore);
const mockedToast = vi.mocked(toast);

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

describe("CredentialStoreIndicator", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("returns null when status is null", () => {
    useAppStore.setState({ credentialStoreStatus: null });

    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    expect(query("credential-store-indicator")).toBeNull();
  });

  it("returns null for none mode", () => {
    const status: CredentialStoreStatusInfo = {
      mode: "none",
      status: "unavailable",
    };
    useAppStore.setState({ credentialStoreStatus: status });

    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    expect(query("credential-store-indicator")).toBeNull();
  });

  it("renders a keychain indicator for os_keychain mode", () => {
    const status: CredentialStoreStatusInfo = {
      mode: "os_keychain",
      status: "unlocked",
    };
    useAppStore.setState({ credentialStoreStatus: status });

    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    const indicator = query("credential-store-indicator");
    expect(indicator).not.toBeNull();
    // jsdom is neither Windows nor a Mac: the Linux keyring (#7183).
    expect(indicator!.textContent).toContain("Keyring");
  });

  it("clicking os_keychain indicator does not lock or open the unlock dialog", () => {
    const status: CredentialStoreStatusInfo = {
      mode: "os_keychain",
      status: "unlocked",
    };
    useAppStore.setState({ credentialStoreStatus: status, unlockDialogOpen: false });

    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    const indicator = query("credential-store-indicator") as HTMLButtonElement;
    act(() => {
      indicator.click();
    });

    expect(useAppStore.getState().unlockDialogOpen).toBe(false);
    expect(mockedLock).not.toHaveBeenCalled();
  });

  describe("master-password chip (#10128)", () => {
    function renderMaster(status: "locked" | "unlocked" | "unavailable", autoLockMinutes?: number) {
      if (autoLockMinutes !== undefined) {
        act(() =>
          __emitSettingsViewForTest(
            { ...DEFAULT_SETTINGS_VIEW, credentialAutoLockMinutes: autoLockMinutes },
            1
          )
        );
      }
      act(() => {
        useAppStore.setState({
          credentialStoreStatus: { mode: "master_password", status },
          unlockDialogOpen: false,
        });
        root.render(withTooltip(<CredentialStoreIndicator />));
      });
      return query("credential-store-indicator") as HTMLButtonElement;
    }

    afterEach(() => {
      stopSettingsSubscription();
    });

    it("says what is locked, with the key glyph of the keychain chip", () => {
      const unlocked = renderMaster("unlocked");
      expect(unlocked.textContent).toBe("Passwords unlocked");
      expect(unlocked.querySelector('[data-icon="key-round"]')).not.toBeNull();
      expect(unlocked.getAttribute("data-state")).toBe("unlocked");
      expect(unlocked.className).toContain("credential-indicator--unlocked");

      const locked = renderMaster("locked");
      expect(locked.textContent).toBe("Passwords locked");
      expect(locked.querySelector('[data-icon="key-round"]')).not.toBeNull();
      expect(locked.getAttribute("data-state")).toBe("locked");
      expect(locked.className).toContain("credential-indicator--locked");
    });

    it("after a reset left no master password, says it is not set up (#10167)", () => {
      const chip = renderMaster("unavailable");
      expect(chip.tagName).toBe("BUTTON");
      expect(chip.textContent).toBe("Passwords not set up");
      expect(chip.textContent).not.toContain("unlocked");
      expect(chip.querySelector('[data-icon="key-round"]')).not.toBeNull();
      expect(chip.getAttribute("data-state")).toBe("not-set-up");
      expect(chip.className).toContain("credential-indicator--button");
      expect(chip.className).not.toContain("credential-indicator--unlocked");
      expect(chip.getAttribute("aria-label")).toBe(
        "Passwords not set up. Show saved password options"
      );
      // The attention mark the unavailable keychain chip carries.
      const dot = query("credential-store-indicator-dot")!;
      expect(dot.getAttribute("class")).toContain("attention-mark--notice");
    });

    it("a not-set-up store's menu offers setup, never Lock now or Unlock… (#10167)", () => {
      const openSettingsTab = vi.fn();
      const original = useAppStore.getState().openSettingsTab;
      useAppStore.setState({ openSettingsTab });
      try {
        renderMaster("unavailable");
        openMenu("credential-store-indicator");
        expect(query("credential-store-menu-lock")).toBeNull();
        expect(query("credential-store-menu-unlock")).toBeNull();
        expect(query("credential-store-menu-auto-lock")).toBeNull();
        const setUp = query("credential-store-menu-set-up")!;
        expect(setUp.textContent).toBe("Set up master password…");
        act(() => setUp.click());
        expect(openSettingsTab).toHaveBeenCalledWith({ category: "security" });
        expect(useAppStore.getState().unlockDialogOpen).toBe(false);
        expect(mockedLock).not.toHaveBeenCalled();
      } finally {
        useAppStore.setState({ openSettingsTab: original });
      }
    });

    it("locked and unlocked chips carry no attention mark", () => {
      renderMaster("unlocked");
      expect(query("credential-store-indicator-dot")).toBeNull();
      renderMaster("locked");
      expect(query("credential-store-indicator-dot")).toBeNull();
    });

    it("is an outlined menu button whose name contains its text", () => {
      const chip = renderMaster("unlocked");
      expect(chip.tagName).toBe("BUTTON");
      expect(chip.getAttribute("type")).toBe("button");
      expect(chip.getAttribute("aria-haspopup")).toBe("menu");
      expect(chip.className).toContain("credential-indicator--button");
      expect(chip.getAttribute("aria-label")).toBe(
        "Passwords unlocked. Show saved password options"
      );
    });

    it("a click opens the menu and never locks by itself", async () => {
      const chip = renderMaster("unlocked");
      await act(async () => {
        chip.click();
      });
      expect(mockedLock).not.toHaveBeenCalled();
      openMenu("credential-store-indicator");
      expect(query("credential-store-menu")).not.toBeNull();
      expect(query("credential-store-menu-lock")?.textContent).toBe("Lock now");
      expect(query("credential-store-menu-auto-lock")?.textContent).toBe(
        "Auto-lock: after 15 minutes without use"
      );
      expect(query("credential-store-menu-settings")?.textContent).toBe("Password settings…");
      expect(mockedLock).not.toHaveBeenCalled();
    });

    it("Lock now locks the store, without a toast (#5859)", async () => {
      mockedLock.mockResolvedValueOnce(undefined);
      renderMaster("unlocked");
      openMenu("credential-store-indicator");
      await act(async () => {
        query("credential-store-menu-lock")!.click();
      });
      expect(mockedLock).toHaveBeenCalledTimes(1);
      expect(mockedToast.success).not.toHaveBeenCalled();
    });

    it("a failed Lock now says so", async () => {
      mockedLock.mockRejectedValueOnce(new Error("boom"));
      renderMaster("unlocked");
      openMenu("credential-store-indicator");
      await act(async () => {
        query("credential-store-menu-lock")!.click();
      });
      expect(mockedToast.error).toHaveBeenCalledWith(expect.stringContaining("lock"));
    });

    it("a locked store offers Unlock…, which opens the unlock dialog", () => {
      renderMaster("locked");
      openMenu("credential-store-indicator");
      expect(query("credential-store-menu-lock")).toBeNull();
      const unlock = query("credential-store-menu-unlock")!;
      expect(unlock.textContent).toBe("Unlock…");
      act(() => unlock.click());
      expect(useAppStore.getState().unlockDialogOpen).toBe(true);
    });

    it("names an idle lock in the menu", () => {
      useAppStore.setState({ credentialLockReason: "idle" });
      try {
        renderMaster("locked", 30);
        openMenu("credential-store-indicator");
        expect(query("credential-store-menu-lock-reason")?.textContent).toBe(
          "Locked after 30 minutes without use"
        );
      } finally {
        act(() => useAppStore.setState({ credentialLockReason: null }));
      }
    });

    it("follows the auto-lock setting, and says when it is off", () => {
      renderMaster("unlocked", 60);
      openMenu("credential-store-indicator");
      expect(query("credential-store-menu-auto-lock")?.textContent).toBe(
        "Auto-lock: after 1 hour without use"
      );
      act(() =>
        __emitSettingsViewForTest({ ...DEFAULT_SETTINGS_VIEW, credentialAutoLockMinutes: 0 }, 2)
      );
      expect(query("credential-store-menu-auto-lock")?.textContent).toBe("Auto-lock: off");
    });

    it("Password settings… opens Settings ▸ Passwords", () => {
      const openSettingsTab = vi.fn();
      const original = useAppStore.getState().openSettingsTab;
      useAppStore.setState({ openSettingsTab });
      try {
        renderMaster("unlocked");
        openMenu("credential-store-indicator");
        act(() => query("credential-store-menu-settings")!.click());
        expect(openSettingsTab).toHaveBeenCalledWith({ category: "security" });
        expect(mockedLock).not.toHaveBeenCalled();
      } finally {
        useAppStore.setState({ openSettingsTab: original });
      }
    });
  });

  describe("the chip names this platform's store (#7183)", () => {
    function renderOn(ua: string, status: CredentialStoreStatusInfo["status"]) {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
      useAppStore.setState({ credentialStoreStatus: { mode: "os_keychain", status } });
      act(() => {
        root.render(withTooltip(<CredentialStoreIndicator />));
      });
      return query("credential-store-indicator")!;
    }

    it.each([
      ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "Keychain", "the macOS Keychain"],
      [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        "Credential Manager",
        "Windows Credential Manager",
      ],
      ["Mozilla/5.0 (X11; Linux x86_64)", "Keyring", "the Secret Service keyring"],
    ])("with %s it says %s", (ua, chip, place) => {
      const working = renderOn(ua, "unlocked");
      expect(working.textContent).toBe(chip);
      expect(tooltipOf(working)).toBe(`Passwords are saved in ${place}`);
      const down = renderOn(ua, "unavailable");
      expect(down.textContent).toBe(`${chip} unavailable`);
      expect(down.getAttribute("aria-label")).toContain(`can't reach ${place}`);
    });
  });

  describe("os_keychain states (#7074)", () => {
    function render(status: CredentialStoreStatusInfo) {
      useAppStore.setState({ credentialStoreStatus: status, unlockDialogOpen: false });
      act(() => {
        root.render(withTooltip(<CredentialStoreIndicator />));
      });
      return query("credential-store-indicator")!;
    }

    it("a working keychain stays a static 'Keychain' label with no attention dot", () => {
      const indicator = render({ mode: "os_keychain", status: "unlocked" });

      expect(indicator.tagName).toBe("SPAN");
      expect(indicator.textContent).toBe("Keyring");
      expect(tooltipOf(indicator)).toBe("Passwords are saved in the Secret Service keyring");
      expect(indicator.getAttribute("data-state")).toBe("available");
      expect(query("credential-store-indicator-dot")).toBeNull();
    });

    it("an unreachable keychain says so with the amber attention dot", () => {
      const indicator = render({ mode: "os_keychain", status: "unavailable" });

      expect(indicator.tagName).toBe("BUTTON");
      expect(indicator.textContent).toBe("Keyring unavailable");
      expect(indicator.getAttribute("data-state")).toBe("unavailable");
      const name = indicator.getAttribute("aria-label")!;
      expect(name).toContain("can't reach the Secret Service keyring");
      expect(name).toContain("saved passwords can't be read or saved");
      expect(name).toContain("Settings ▸ Passwords");
      expect(tooltipOf(indicator)).toBe(name);
      const dot = query("credential-store-indicator-dot")!;
      expect(dot.getAttribute("class")).toContain("attention-mark--notice");
      expect(dot.getAttribute("data-icon")).toBe("warning");
      expect(dot.getAttribute("aria-hidden")).toBe("true");
    });

    it("clicking the unavailable indicator opens Settings ▸ Passwords", () => {
      const openSettingsTab = vi.fn();
      const original = useAppStore.getState().openSettingsTab;
      useAppStore.setState({ openSettingsTab });
      try {
        const indicator = render({ mode: "os_keychain", status: "unavailable" });
        act(() => {
          indicator.click();
        });

        expect(openSettingsTab).toHaveBeenCalledWith({ category: "security" });
        expect(useAppStore.getState().unlockDialogOpen).toBe(false);
        expect(mockedLock).not.toHaveBeenCalled();
      } finally {
        useAppStore.setState({ openSettingsTab: original });
      }
    });
  });
});
