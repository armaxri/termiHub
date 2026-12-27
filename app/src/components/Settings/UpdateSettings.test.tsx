import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { UpdateSettings } from "./UpdateSettings";
import { checkA11y } from "@/test/axe";
import { toast } from "@/components/ui";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

const { openExternalUrl: openUrl } = await import("@/services/openExternalUrl");
const mockedOpenUrl = vi.mocked(openUrl);

const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(<UpdateSettings />);
  });
}

function query(testId: string): Element | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

setupSettingsRegion();

describe("UpdateSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    mockedInvoke.mockResolvedValue(undefined);
    mockedOpenUrl.mockClear();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("renders 'Check for updates' as the same button as About (#8409)", async () => {
    await render();
    const btn = query("update-check-now") as HTMLButtonElement | null;
    expect(btn).not.toBeNull();
    expect(btn?.tagName).toBe("BUTTON");
    expect(btn?.className).toContain("ui-btn--secondary");
    expect(btn?.textContent).toBe("Check for updates");
  });

  it("shows its heading on the settings page and drops it in the dialog (#8409)", async () => {
    await render();
    expect(container.querySelector(".settings-section__heading")?.textContent).toBe("Updates");
    await act(async () => {
      root.render(<UpdateSettings showHeading={false} />);
    });
    expect(container.querySelector(".settings-section__heading")).toBeNull();
  });

  it("puts Latest version and Last checked in the build-info label column (#8409)", async () => {
    await render();
    const rows = query("update-build-info")!.querySelector(".build-info__rows")!;
    expect(rows.contains(query("update-latest-version"))).toBe(true);
    expect(rows.contains(query("update-last-checked"))).toBe(true);
  });

  it("triggers an update check when 'Check for updates' is clicked", async () => {
    const checkForUpdates = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ checkForUpdates });
    await render();
    await act(async () => {
      (query("update-check-now") as HTMLElement).click();
    });
    expect(checkForUpdates).toHaveBeenCalledWith(true);
  });

  it("shows 'Open downloads page' when an update is available", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: {
        available: true,
        latestVersion: "9.9.9",
        releaseUrl: "https://example.com/release",
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "updateAvailable",
      },
    });
    await render();
    const btn = query("update-open-downloads") as HTMLButtonElement | null;
    expect(btn).not.toBeNull();
    expect(btn?.className).toContain("ui-btn--primary");
  });

  it("opens the release URL when 'Open downloads page' is clicked", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: {
        available: true,
        latestVersion: "9.9.9",
        releaseUrl: "https://example.com/release",
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "updateAvailable",
      },
    });
    await render();
    await act(async () => {
      (query("update-open-downloads") as HTMLElement).click();
    });
    expect(mockedOpenUrl).toHaveBeenCalledWith("https://example.com/release");
  });

  it("shows the newer develop build and an 'Open download page' button (#5023)", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: {
        available: true,
        latestVersion: "0e3504c",
        releaseUrl: "https://github.com/armaxri/termiHub/releases/tag/dev-develop-latest",
        releaseNotes: "",
        isSecurity: false,
        channel: "develop",
        outcome: "updateAvailable",
        buildCommit: "0e3504c",
        buildPublishedAt: "2026-10-26T23:31:19+00:00",
      },
    });
    await render();
    expect(container.textContent).toContain("Latest develop build");
    expect(query("update-latest-version")?.textContent).toMatch(/^built .+ from 0e3504c$/);
    const btn = query("update-open-downloads") as HTMLButtonElement;
    expect(btn.textContent).toBe("Open download page (opens in browser)");
    await act(async () => {
      btn.click();
    });
    expect(mockedOpenUrl).toHaveBeenCalledWith(
      "https://github.com/armaxri/termiHub/releases/tag/dev-develop-latest"
    );
  });

  it("says 'Not checked for this build' when the build does not check", async () => {
    useAppStore.setState({
      updateCheckState: "up-to-date",
      updateInfo: {
        available: false,
        latestVersion: "0.1.0-dev",
        releaseUrl: "",
        releaseNotes: "",
        isSecurity: false,
        channel: "none",
        outcome: "notChecking",
      },
    });
    await render();
    expect(query("update-latest-version")?.textContent).toBe("Not checked for this build");
  });

  it("says 'No stable release yet' calmly when the feed has none (#7233)", async () => {
    seedSettings({ updates: { autoCheck: true, lastCheckTime: "2026-12-10T08:00:00Z" } });
    useAppStore.setState({
      updateCheckState: "up-to-date",
      updateCheckFailureReason: null,
      updateInfo: {
        available: false,
        latestVersion: "0.1.0",
        releaseUrl: "",
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "noStableRelease",
      },
    });
    await render();
    const latest = query("update-latest-version");
    expect(latest?.textContent).toBe("No stable release yet");
    expect(latest?.className ?? "").not.toContain("error");
    expect(query("update-check-error")).toBeNull();
    expect(query("update-open-downloads")).toBeNull();
    expect(await checkA11y(container)).toHaveNoViolations();
  });

  it("shows a failed check as 'Check failed' with the backend's reason (#5651)", async () => {
    seedSettings({ updates: { autoCheck: true, lastCheckTime: "2026-11-13T08:00:00Z" } });
    useAppStore.setState({
      updateCheckState: "error",
      updateCheckFailureReason: "GitHub API returned HTTP 503",
      updateInfo: null,
    });
    await render();
    const latest = query("update-latest-version");
    expect(latest?.textContent).toBe("Check failed");
    expect(query("update-last-checked")?.textContent).not.toBe("Never");
  });

  it("shows why a check failed in place, not in a tooltip (#6898)", async () => {
    useAppStore.setState({
      updateCheckState: "error",
      updateCheckFailureReason: "GitHub API returned HTTP 503",
      updateInfo: null,
    });
    await render();
    expect(query("update-latest-version")?.getAttribute("title")).toBeNull();
    const notice = query("update-check-error");
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(query("update-check-error-summary")?.textContent).toBe(
      "Couldn't check for updates. Check your connection and try again."
    );
    expect(query("update-check-error-details")?.textContent).toBe("GitHub API returned HTTP 503");
    expect(query("update-check-now")).not.toBeNull();
    expect(await checkA11y(container)).toHaveNoViolations();
  });

  it("shows no failure line after a successful check (#6898)", async () => {
    useAppStore.setState({ updateCheckState: "up-to-date", updateInfo: null });
    await render();
    expect(query("update-check-error")).toBeNull();
  });

  it("does not say 'Not checked for this build' for a feed-backed result without a URL (#5651)", async () => {
    seedSettings({ updates: { autoCheck: true, lastCheckTime: "2026-11-13T08:00:00Z" } });
    useAppStore.setState({
      updateCheckState: "up-to-date",
      updateInfo: {
        available: false,
        latestVersion: "0.1.0",
        releaseUrl: "",
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "upToDate",
      },
    });
    await render();
    expect(query("update-latest-version")?.textContent).toBe("Up to date");
  });

  it("says 'Not checked yet' before any check has run (#5615)", async () => {
    await render();
    expect(query("update-latest-version")?.textContent).toBe("Not checked yet");
    expect(query("update-last-checked")?.textContent).toBe("Never");
  });

  it("never says 'Up to date' while last checked is 'Never' (#5615)", async () => {
    useAppStore.setState({
      updateCheckState: "up-to-date",
      updateInfo: {
        available: false,
        latestVersion: "0.1.0",
        releaseUrl: "https://example/0.1.0",
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "upToDate",
      },
    });
    await render();
    expect(query("update-last-checked")?.textContent).toBe("Never");
    expect(query("update-latest-version")?.textContent).toBe("Not checked yet");
  });

  it("says 'Up to date' once a completed check recorded a time (#5615)", async () => {
    seedSettings({ updates: { autoCheck: true, lastCheckTime: "2026-11-13T08:00:00Z" } });
    useAppStore.setState({
      updateCheckState: "up-to-date",
      updateInfo: {
        available: false,
        latestVersion: "0.1.0",
        releaseUrl: "https://example/0.1.0",
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "upToDate",
      },
    });
    await render();
    expect(query("update-last-checked")?.textContent).not.toBe("Never");
    expect(query("update-latest-version")?.textContent).toBe("Up to date");
  });

  it("does not reuse a previous session's result before this launch checked (#5615)", async () => {
    seedSettings({ updates: { autoCheck: true, lastCheckTime: "2026-11-13T08:00:00Z" } });
    await render();
    expect(query("update-latest-version")?.textContent).toBe("Not checked since launch");
  });

  it("names the manual-check button as it is labelled (#5615)", async () => {
    await render();
    expect(container.textContent).toContain("\u201cCheck for updates\u201d always works.");
  });

  it("does not hand a disallowed-scheme release URL to the OS opener", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: {
        available: true,
        latestVersion: "9.9.9",
        releaseUrl: "file:///etc/passwd",
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "updateAvailable",
      },
    });
    await render();
    await act(async () => {
      (query("update-open-downloads") as HTMLElement).click();
    });
    expect(mockedOpenUrl).not.toHaveBeenCalled();
  });

  it("offers a skipped version again with 'Offer again' (#9111)", async () => {
    const clearSkippedUpdateVersion = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ clearSkippedUpdateVersion });
    seedSettings({ updates: { autoCheck: true, skippedVersion: "1.0.0" } });
    await render();
    const btn = query("update-clear-skipped") as HTMLButtonElement | null;
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toBe("Offer again");
    await act(async () => {
      btn?.click();
    });
    expect(clearSkippedUpdateVersion).toHaveBeenCalled();
  });

  describe("in-app update (#5758)", () => {
    const update = {
      available: true,
      latestVersion: "0.2.0",
      releaseUrl: "https://example.com/release",
      releaseNotes: "",
      isSecurity: false,
      channel: "stable" as const,
      outcome: "updateAvailable" as const,
    };

    it("offers 'Download and install' first and keeps the downloads page", async () => {
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: { ...update, installMethod: "inApp" },
      });
      await render();
      const install = query("update-install-download") as HTMLButtonElement;
      expect(install.textContent).toContain("Download and install");
      expect(install.className).toContain("ui-btn--primary");
      expect(query("update-open-downloads")?.className).toContain("ui-btn--secondary");
      expect(query("update-install-hint")).toBeNull();
    });

    it("starts the download only on click", async () => {
      const downloadAppUpdate = vi.fn().mockResolvedValue(undefined);
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: { ...update, installMethod: "inApp" },
        downloadAppUpdate,
      });
      await render();
      expect(downloadAppUpdate).not.toHaveBeenCalled();
      await act(async () => {
        (query("update-install-download") as HTMLElement).click();
      });
      expect(downloadAppUpdate).toHaveBeenCalledTimes(1);
    });

    it("shows the download progress, then 'Restart to update'", async () => {
      const restartToInstallUpdate = vi.fn().mockResolvedValue(undefined);
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: { ...update, installMethod: "inApp" },
        appUpdateInstall: { phase: "downloading", version: "0.2.0", downloaded: 1, total: 4 },
        restartToInstallUpdate,
      });
      await render();
      expect(query("update-install-progress")?.textContent).toContain("Downloading… 25%");
      expect(query("update-install-download")).toBeNull();

      await act(async () => {
        useAppStore.setState({
          appUpdateInstall: { phase: "ready", version: "0.2.0", downloaded: 4, total: 4 },
        });
      });
      const restart = query("update-install-restart") as HTMLButtonElement;
      expect(restart.textContent).toContain("Restart to update");
      expect(restartToInstallUpdate).not.toHaveBeenCalled();
      await act(async () => {
        restart.click();
      });
      expect(restartToInstallUpdate).toHaveBeenCalledTimes(1);
    });

    it("keeps the downloads page as the only action for a .deb/.rpm install, with a hint", async () => {
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: {
          ...update,
          installMethod: "releasePage",
          releasePageReason: "packageManager",
        },
      });
      await render();
      expect(query("update-install-download")).toBeNull();
      expect(query("update-open-downloads")?.className).toContain("ui-btn--primary");
      expect(query("update-install-hint")?.textContent).toMatch(/\.deb or \.rpm/);
    });

    it("says why a build without an updater key installs by hand (#7040)", async () => {
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: { ...update, installMethod: "releasePage", releasePageReason: "noUpdaterKey" },
      });
      await render();
      expect(query("update-install-download")).toBeNull();
      expect(query("update-install-hint")?.textContent).toBe(
        "This build isn't signed for in-app updates, so it can't install them itself. Download v0.2.0 and install it over this one. Your connections and settings are kept."
      );
      expect(query("update-open-downloads")?.className).toContain("ui-btn--primary");
    });

    it("keeps a refused signature in place and leaves only the downloads page (#6898)", async () => {
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: { ...update, installMethod: "inApp" },
        appUpdateFailure: {
          kind: "signature",
          message: "The update download failed: Invalid signature",
          version: "0.2.0",
        },
      });
      await render();
      // The rehearsal (#7308) binds to the kind, never to the wording.
      expect(query("update-install-error")?.getAttribute("data-kind")).toBe("signature");
      expect(query("update-install-error-summary")?.textContent).toBe(
        "The downloaded update failed its signature check and was discarded. Nothing was installed. Use “Open downloads page”, and report this if it happens again."
      );
      expect(query("update-install-error-details")?.textContent).toBe(
        "The update download failed: Invalid signature"
      );
      // Never an offer to download (or install) the refused file again.
      expect(query("update-install-download")).toBeNull();
      expect(query("update-open-downloads")?.className).toContain("ui-btn--primary");
    });

    it("ignores a failure of another version (#6898)", async () => {
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: { ...update, installMethod: "inApp" },
        appUpdateFailure: { kind: "signature", message: "x", version: "0.1.9" },
      });
      await render();
      expect(query("update-install-error")).toBeNull();
      expect(query("update-install-download")).not.toBeNull();
    });

    it("toasts a dropped download with a Retry download that downloads again (#6898, #9111)", async () => {
      const error = vi.spyOn(toast, "error");
      const downloadAppUpdate = vi
        .fn()
        .mockRejectedValueOnce({ kind: "network", message: "reset", version: "0.2.0" })
        .mockResolvedValue(undefined);
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: { ...update, installMethod: "inApp" },
        downloadAppUpdate,
      });
      await render();
      await act(async () => {
        (query("update-install-download") as HTMLElement).click();
      });
      expect(error).toHaveBeenCalledWith(
        "Couldn't download the update",
        expect.objectContaining({
          description:
            "The download stopped before it finished. Nothing was installed. Check your connection, then use “Retry download”.",
          action: expect.objectContaining({ label: "Retry download" }),
        })
      );
      // The page's own button now says the same as the toast's (#9111). The
      // store records the failure; its action is mocked here.
      await act(async () => {
        useAppStore.setState({
          appUpdateFailure: { kind: "network", message: "reset", version: "0.2.0" },
        });
      });
      expect(query("update-install-download")?.textContent).toBe("Retry download");
      const retry = error.mock.calls[0][1]?.action;
      await act(async () => {
        retry?.onClick();
      });
      expect(downloadAppUpdate).toHaveBeenCalledTimes(2);
    });

    it("hides Open downloads page while the update downloads (#9111)", async () => {
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: { ...update, installMethod: "inApp" },
        appUpdateInstall: { phase: "downloading", version: "0.2.0", downloaded: 1, total: 4 },
      });
      await render();
      expect(query("update-install-progress")).not.toBeNull();
      expect(query("update-open-downloads")).toBeNull();
    });

    it("toasts a refused signature with Open downloads page, no Retry and no raw error twice (#6898, #9111)", async () => {
      const error = vi.spyOn(toast, "error");
      const downloadAppUpdate = vi.fn().mockRejectedValue({
        kind: "signature",
        message: "The update download failed: Invalid signature",
        version: "0.2.0",
      });
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: { ...update, installMethod: "inApp" },
        downloadAppUpdate,
      });
      await render();
      await act(async () => {
        (query("update-install-download") as HTMLElement).click();
      });
      expect(error).toHaveBeenCalledTimes(1);
      const [title, opts] = error.mock.calls[0];
      expect(title).toBe("Couldn't verify the update");
      expect(opts?.description).toMatch(/failed its signature check and was discarded/);
      expect(opts?.description).toMatch(/Nothing was installed/);
      expect(opts?.description).not.toMatch(/download failed/i);
      expect(opts?.action).toEqual(
        expect.objectContaining({
          label: "Open downloads page",
          testId: "update-install-open-downloads",
        })
      );
      await act(async () => {
        opts?.action?.onClick();
      });
      expect(mockedOpenUrl).toHaveBeenCalledWith(update.releaseUrl);
    });

    it("has no a11y violations while downloading", async () => {
      useAppStore.setState({
        updateCheckState: "available",
        updateInfo: { ...update, installMethod: "inApp" },
        appUpdateInstall: { phase: "downloading", version: "0.2.0", downloaded: 1, total: null },
      });
      await render();
      expect(await checkA11y(container)).toHaveNoViolations();
    });
  });

  describe("auto-check toggle (#5846)", () => {
    it("is one switch named by its label, not a pair of radio cards", async () => {
      await render();
      const toggle = query("update-auto-check") as HTMLElement;
      expect(toggle.getAttribute("role")).toBe("switch");
      expect(toggle.getAttribute("aria-label")).toBe("Check for updates automatically");
      expect(container.querySelector("[role='radiogroup']")).toBeNull();
      expect(query("update-auto-check-on")).toBeNull();
      expect(query("update-auto-check-off")).toBeNull();
    });

    it("is on by default", async () => {
      await render();
      expect(query("update-auto-check")?.getAttribute("aria-checked")).toBe("true");
    });

    it("says when it checks and that Check for updates always works", async () => {
      await render();
      expect(query("update-auto-check-hint")?.textContent).toBe(
        "On startup and every 24 hours. “Check for updates” always works."
      );
    });

    it("turns automatic checks off and persists it", async () => {
      await render();
      await act(async () => {
        (query("update-auto-check") as HTMLElement).click();
      });
      expect(mockedInvoke).toHaveBeenCalledWith("set_update_auto_check", { enabled: false });
    });

    it("puts the backend back and names the setting when storing it fails (#9431)", async () => {
      const failure = vi.spyOn(toast, "failure");
      mockedInvoke.mockImplementation((cmd) =>
        cmd === "save_settings"
          ? Promise.reject(new Error("settings file is read-only"))
          : Promise.resolve(undefined)
      );
      await render();
      await act(async () => {
        (query("update-auto-check") as HTMLElement).click();
      });
      await act(async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });
      expect(mockedInvoke).toHaveBeenCalledWith("set_update_auto_check", { enabled: false });
      expect(mockedInvoke).toHaveBeenLastCalledWith("set_update_auto_check", { enabled: true });
      expect(failure).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Couldn't save “Check for updates automatically”",
          retry: expect.any(Function),
        })
      );
    });

    it("says so when the setting cannot be saved (#6898)", async () => {
      const error = vi.spyOn(toast, "error");
      mockedInvoke.mockImplementation((cmd) =>
        cmd === "set_update_auto_check"
          ? Promise.reject(new Error("disk full"))
          : Promise.resolve(undefined)
      );
      await render();
      await act(async () => {
        (query("update-auto-check") as HTMLElement).click();
      });
      expect(error).toHaveBeenCalledWith(
        "Couldn't save “Check for updates automatically”",
        expect.objectContaining({ description: "disk full" })
      );
      expect(query("update-auto-check")?.getAttribute("aria-checked")).toBe("true");
    });

    it("shows Default while automatic checks follow the default (#7897)", async () => {
      seedSettings({ updates: { autoCheck: true } });
      await render();
      expect(query("update-auto-check-default")?.textContent).toBe("Default");
      expect(query("update-auto-check-reset")).toBeNull();
    });

    it("offers Reset once turned off, and Reset turns checks back on (#7897)", async () => {
      seedSettings({ updates: { autoCheck: false } });
      await render();
      expect(query("update-auto-check-default")).toBeNull();
      await act(async () => {
        (query("update-auto-check-reset") as HTMLElement).click();
      });
      expect(mockedInvoke).toHaveBeenCalledWith("set_update_auto_check", { enabled: true });
      expect(query("update-auto-check")?.getAttribute("aria-checked")).toBe("true");
      expect(query("update-auto-check-default")?.textContent).toBe("Default");
    });

    it("has no a11y violations", async () => {
      await render();
      expect(await checkA11y(container)).toHaveNoViolations();
    });
  });
});
