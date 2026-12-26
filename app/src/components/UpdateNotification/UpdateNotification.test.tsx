/**
 * Tests for UpdateNotification after the Button-primitive migration.
 *
 * Covers that the migrated actions still run (open downloads, skip, toggle
 * notes) and that "Open downloads page" is no longer silent on failure: an
 * openUrl rejection now surfaces a toast.error via the async Button lifecycle
 * (per the reactive design rule), instead of only logging.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { flushAsync as flush } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { openExternalUrl as openUrl } from "@/services/openExternalUrl";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui/Toast";
import { UpdateNotification } from "./UpdateNotification";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";

vi.mock("@/services/openExternalUrl", () => ({
  openExternalUrl: vi.fn(() => Promise.resolve()),
}));

// Button surfaces async rejections through the ./Toast/toast module directly.
vi.mock("@/components/ui/Toast/toast", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui/Toast/toast")>(
    "@/components/ui/Toast/toast"
  );
  const { failureTo } = await import("@/test/toastFailure");
  const error = vi.fn();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      error,
      success: vi.fn(),
      // A failure toast reads as "title — reason" through the error spy (#7012).
      failure: (f: Parameters<typeof failureTo>[1]) => failureTo(error, f),
    },
  };
});

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    getAppInfo: vi.fn(() => Promise.resolve({ version: "1.0.0" })),
  };
});

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const mockedOpenUrl = vi.mocked(openUrl);

let container: HTMLDivElement;
let root: Root;

function byTestId(id: string): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
}

setupSettingsRegion();

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({
    updateInfo: {
      available: true,
      latestVersion: "2.0.0",
      releaseUrl: "https://example.com/release",
      releaseNotes: "Fixed things.",
      isSecurity: false,
      channel: "stable",
      outcome: "updateAvailable",
    },
    updateNotificationDismissed: false,
    appUpdateFailure: null,
    dismissUpdateNotification: vi.fn(),
    skipUpdate: vi.fn(() => Promise.resolve()),
  });
  seedSettings({ updates: { autoCheck: true, skippedVersion: undefined } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render() {
  await act(async () => {
    root.render(<UpdateNotification />);
  });
  await flush();
}

describe("UpdateNotification (Button migration)", () => {
  it("renders the migrated action buttons via the Button primitive", async () => {
    await render();
    expect(byTestId("update-notification-open-downloads")).not.toBeNull();
    expect(byTestId("update-notification-whats-new")).not.toBeNull();
    expect(byTestId("update-notification-skip")).not.toBeNull();
    // All compose from the shared primitive.
    expect(byTestId("update-notification-open-downloads")!.className).toContain("ui-btn");
  });

  it("marks Open downloads page as opening the browser (#9112)", async () => {
    await render();
    const btn = byTestId("update-notification-open-downloads")!;
    expect(btn.querySelector("[data-testid='external-mark']")).not.toBeNull();
    expect(btn.textContent).toContain("(opens in browser)");
    expect(
      byTestId("update-notification-skip")!.querySelector("[data-testid='external-mark']")
    ).toBeNull();
  });

  it("opens the downloads page and dismisses on success", async () => {
    const dismiss = vi.fn();
    useAppStore.setState({ dismissUpdateNotification: dismiss });
    await render();

    await act(async () => {
      byTestId("update-notification-open-downloads")!.click();
    });
    await flush();

    expect(mockedOpenUrl).toHaveBeenCalledWith("https://example.com/release");
    expect(dismiss).toHaveBeenCalled();
  });

  it("surfaces a toast error when opening the downloads page fails", async () => {
    mockedOpenUrl.mockRejectedValueOnce(new Error("no browser"));
    const dismiss = vi.fn();
    useAppStore.setState({ dismissUpdateNotification: dismiss });
    await render();

    await act(async () => {
      byTestId("update-notification-open-downloads")!.click();
    });
    await flush();

    expect(toast.error).toHaveBeenCalled();
    // Failure must not silently dismiss the notification.
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("does not open a disallowed-scheme release URL and does not dismiss", async () => {
    useAppStore.setState({
      updateInfo: {
        available: true,
        latestVersion: "2.0.0",
        releaseUrl: "javascript:alert(1)",
        releaseNotes: "Fixed things.",
        isSecurity: false,
        channel: "stable",
        outcome: "updateAvailable",
      },
    });
    const dismiss = vi.fn();
    useAppStore.setState({ dismissUpdateNotification: dismiss });
    await render();

    await act(async () => {
      byTestId("update-notification-open-downloads")!.click();
    });
    await flush();

    expect(mockedOpenUrl).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
  });

  it("skips this version via the migrated ghost button", async () => {
    const skip = vi.fn(() => Promise.resolve());
    useAppStore.setState({ skipUpdate: skip });
    await render();

    await act(async () => {
      byTestId("update-notification-skip")!.click();
    });
    await flush();

    expect(skip).toHaveBeenCalled();
  });

  it("toggles the release notes panel via the What's new button", async () => {
    await render();
    expect(byTestId("update-notification-notes")).toBeNull();

    await act(async () => {
      byTestId("update-notification-whats-new")!.click();
    });
    await flush();

    expect(byTestId("update-notification-notes")).not.toBeNull();
  });
});

const DEVELOP_URL = "https://github.com/armaxri/termiHub/releases/tag/dev-develop-latest";

describe("UpdateNotification (develop build, #5023)", () => {
  beforeEach(() => {
    useAppStore.setState({
      updateInfo: {
        available: true,
        latestVersion: "0e3504c",
        releaseUrl: DEVELOP_URL,
        releaseNotes: "",
        isSecurity: false,
        channel: "develop",
        outcome: "updateAvailable",
        buildCommit: "0e3504c",
        buildPublishedAt: "2026-10-26T23:31:19+00:00",
      },
    });
  });

  it("shows develop wording with the build date and short commit", async () => {
    await render();
    expect(container.textContent).toContain("A newer develop build is available");
    const detail = byTestId("update-notification-develop")!.textContent ?? "";
    expect(detail).toMatch(/^Built .+ from 0e3504c$/);
    expect(detail).toContain("2026");
    // No semver headline and no release-notes toggle for develop builds.
    expect(container.textContent).not.toContain("termiHub v");
    expect(byTestId("update-notification-whats-new")).toBeNull();
  });

  it("labels the button 'Open download page' and opens the pre-release page", async () => {
    const dismiss = vi.fn();
    useAppStore.setState({ dismissUpdateNotification: dismiss });
    await render();
    const btn = byTestId("update-notification-open-downloads")!;
    expect(btn.textContent).toBe("Open download page (opens in browser)");

    await act(async () => {
      btn.click();
    });
    await flush();

    expect(mockedOpenUrl).toHaveBeenCalledWith(DEVELOP_URL);
    expect(dismiss).toHaveBeenCalled();
  });

  it("offers 'Skip this build' instead of 'Skip this version'", async () => {
    await render();
    expect(byTestId("update-notification-skip")!.textContent).toBe("Skip this build");
  });

  it("stays hidden when the develop build is already current", async () => {
    useAppStore.setState({
      updateInfo: {
        available: false,
        latestVersion: "0e3504c",
        releaseUrl: DEVELOP_URL,
        releaseNotes: "",
        isSecurity: false,
        channel: "develop",
        outcome: "upToDate",
      },
    });
    await render();
    expect(byTestId("update-notification-develop")).toBeNull();
    expect(container.textContent).toBe("");
  });
});

describe("UpdateNotification in-app update (#5758)", () => {
  it("offers 'Download and install' where the signed updater applies", async () => {
    const downloadAppUpdate = vi.fn(() => Promise.resolve());
    useAppStore.setState({
      updateInfo: { ...useAppStore.getState().updateInfo!, installMethod: "inApp" },
      downloadAppUpdate,
    });
    await render();
    const install = byTestId("update-notification-install-download");
    expect(install).not.toBeNull();
    expect(byTestId("update-notification-open-downloads")!.className).toContain(
      "ui-btn--secondary"
    );
    await act(async () => {
      install!.click();
    });
    expect(downloadAppUpdate).toHaveBeenCalledTimes(1);
  });

  it("keeps only the downloads page when the update installs from there", async () => {
    useAppStore.setState({
      updateInfo: {
        ...useAppStore.getState().updateInfo!,
        installMethod: "releasePage",
        releasePageReason: "packageManager",
      },
    });
    await render();
    expect(byTestId("update-notification-install-download")).toBeNull();
    expect(byTestId("update-notification-open-downloads")!.className).toContain("ui-btn--primary");
  });
});

describe("UpdateNotification failures (#6898)", () => {
  it("raises an error toast and stays open when skipping fails", async () => {
    const dismiss = vi.fn();
    useAppStore.setState({
      skipUpdate: vi.fn(() => Promise.reject(new Error("Could not skip this version: disk full"))),
      dismissUpdateNotification: dismiss,
    });
    await render();
    await act(async () => {
      byTestId("update-notification-skip")!.click();
    });
    await flush();
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/^Couldn't .* — Could not skip this version: disk full/)
    );
    expect(byTestId("update-notification")).not.toBeNull();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("uses a notes icon, not the refresh icon, for What's new", async () => {
    await render();
    const button = byTestId("update-notification-whats-new")!;
    expect(button.querySelector(".lucide-scroll-text")).not.toBeNull();
    expect(button.querySelector(".lucide-refresh-cw")).toBeNull();
  });

  it("shows a refused signature inline and offers only the downloads page", async () => {
    useAppStore.setState({
      updateInfo: { ...useAppStore.getState().updateInfo!, installMethod: "inApp" },
      appUpdateFailure: {
        kind: "signature",
        message: "The update download failed: Invalid signature",
        version: "2.0.0",
      },
    });
    await render();
    const line = byTestId("update-notification-install-error-summary");
    expect(line?.textContent).toContain("failed its signature check and was discarded");
    expect(line?.textContent).toContain("Nothing was installed");
    expect(byTestId("update-notification-install-download")).toBeNull();
    expect(byTestId("update-notification-open-downloads")!.className).toContain("ui-btn--primary");
  });

  it("keeps a dropped download inline and still offers the download", async () => {
    useAppStore.setState({
      updateInfo: { ...useAppStore.getState().updateInfo!, installMethod: "inApp" },
      appUpdateFailure: { kind: "network", message: "reset", version: "2.0.0" },
    });
    await render();
    expect(byTestId("update-notification-install-error-summary")?.textContent).toContain(
      "The download stopped"
    );
    expect(byTestId("update-notification-install-download")).not.toBeNull();
  });
});

describe("UpdateNotification skip undo (#6899)", () => {
  it("offers Undo after skipping, which restores the version", async () => {
    const info = vi.spyOn(toast, "info");
    const undoSkipUpdate = vi.fn(() => Promise.resolve());
    useAppStore.setState({ undoSkipUpdate });
    await render();
    await act(async () => {
      byTestId("update-notification-skip")!.click();
    });
    await flush();
    expect(info).toHaveBeenCalledWith(
      "Skipped v2.0.0",
      expect.objectContaining({
        testId: "update-skip-toast",
        action: expect.objectContaining({ label: "Undo" }),
      })
    );
    info.mock.calls[0][1]?.action?.onClick();
    expect(undoSkipUpdate).toHaveBeenCalledTimes(1);
  });

  it("offers no Undo when the skip failed", async () => {
    const info = vi.spyOn(toast, "info");
    useAppStore.setState({ skipUpdate: vi.fn(() => Promise.reject(new Error("disk full"))) });
    await render();
    await act(async () => {
      byTestId("update-notification-skip")!.click();
    });
    await flush();
    expect(info).not.toHaveBeenCalled();
  });
});
