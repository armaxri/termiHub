import { tooltipOf, withTooltip } from "@/test/tooltip";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { CredentialStoreIndicator } from "./CredentialStoreIndicator";
import { CredentialStoreStatusInfo } from "@/types/credential";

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

  it("renders locked state for master_password mode", () => {
    const status: CredentialStoreStatusInfo = {
      mode: "master_password",
      status: "locked",
    };
    useAppStore.setState({ credentialStoreStatus: status });

    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    const indicator = query("credential-store-indicator");
    expect(indicator).not.toBeNull();
    expect(indicator!.textContent).toContain("Locked");
  });

  it("renders unlocked state for master_password mode", () => {
    const status: CredentialStoreStatusInfo = {
      mode: "master_password",
      status: "unlocked",
    };
    useAppStore.setState({ credentialStoreStatus: status });

    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    const indicator = query("credential-store-indicator");
    expect(indicator).not.toBeNull();
    expect(indicator!.textContent).toContain("Unlocked");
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

  it("clicking locked indicator opens unlock dialog", () => {
    const status: CredentialStoreStatusInfo = {
      mode: "master_password",
      status: "locked",
    };
    useAppStore.setState({ credentialStoreStatus: status, unlockDialogOpen: false });

    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    const indicator = query("credential-store-indicator") as HTMLButtonElement;
    act(() => {
      indicator.click();
    });

    expect(useAppStore.getState().unlockDialogOpen).toBe(true);
  });

  it("clicking unlocked indicator calls lockCredentialStore", async () => {
    mockedLock.mockResolvedValueOnce(undefined);
    const status: CredentialStoreStatusInfo = {
      mode: "master_password",
      status: "unlocked",
    };
    useAppStore.setState({ credentialStoreStatus: status });

    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    const indicator = query("credential-store-indicator") as HTMLButtonElement;
    await act(async () => {
      indicator.click();
    });

    expect(mockedLock).toHaveBeenCalled();
  });

  it("locks the store without a toast: the indicator shows it (#5859)", async () => {
    mockedLock.mockResolvedValueOnce(undefined);
    const status: CredentialStoreStatusInfo = {
      mode: "master_password",
      status: "unlocked",
    };
    useAppStore.setState({ credentialStoreStatus: status });

    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    const indicator = query("credential-store-indicator") as HTMLButtonElement;
    await act(async () => {
      indicator.click();
    });

    expect(mockedToast.success).not.toHaveBeenCalled();
  });

  it("shows an error toast when locking fails", async () => {
    mockedLock.mockRejectedValueOnce(new Error("boom"));
    const status: CredentialStoreStatusInfo = {
      mode: "master_password",
      status: "unlocked",
    };
    useAppStore.setState({ credentialStoreStatus: status });

    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    const indicator = query("credential-store-indicator") as HTMLButtonElement;
    await act(async () => {
      indicator.click();
    });

    expect(mockedToast.error).toHaveBeenCalledWith(expect.stringContaining("lock"));
    expect(mockedToast.success).not.toHaveBeenCalled();
  });

  it("is a lock button whose name says the state and the action (#5839)", () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    const indicator = query("credential-store-indicator")!;
    expect(indicator.tagName).toBe("BUTTON");
    expect(indicator.getAttribute("type")).toBe("button");
    expect(indicator.getAttribute("data-state")).toBe("unlocked");
    expect(indicator.getAttribute("aria-label")).toBe("Unlocked, lock saved passwords now");
    // Normal-contrast outlined control, not the muted status text.
    expect(indicator.className).toContain("credential-indicator--button");
    expect(indicator.className).toContain("credential-indicator--unlocked");
  });

  it("names the locked state and the unlock action (#5839)", () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "locked" },
    });
    act(() => {
      root.render(withTooltip(<CredentialStoreIndicator />));
    });

    const indicator = query("credential-store-indicator")!;
    expect(indicator.getAttribute("data-state")).toBe("locked");
    expect(indicator.getAttribute("aria-label")).toBe("Locked, unlock saved passwords");
    expect(indicator.textContent).toBe("Locked");
    expect(indicator.className).toContain("credential-indicator--locked");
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
