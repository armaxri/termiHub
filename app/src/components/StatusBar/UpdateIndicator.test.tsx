/**
 * The status bar's update chip holds live state only (#5559): no permanent
 * version text on an up-to-date release build (the version lives in Settings ▸
 * About), an "Update v<latest>" chip while an update is available, and the
 * "develop" badge on a develop-branch build.
 */
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { resetAppInfoCache } from "@/hooks/useAppInfo";
import type { AppInfo } from "@/types/generated/AppInfo";
import type { UpdateInfo } from "@/types/generated/UpdateInfo";
import { UpdateIndicator } from "./UpdateIndicator";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";

const { invoke } = await import("@tauri-apps/api/core");
const mockedInvoke = vi.mocked(invoke);

const RELEASE: AppInfo = {
  version: "0.1.0",
  gitHash: "abc",
  isDev: false,
  buildBranch: "main",
  buildCommitTime: null,
};

const UPDATE: UpdateInfo = {
  available: true,
  latestVersion: "0.2.0",
  releaseUrl: "https://example.invalid/r",
  releaseNotes: "",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
};

setupSettingsRegion();

let container: HTMLDivElement;
let root: Root;

async function render(info: AppInfo): Promise<void> {
  mockedInvoke.mockImplementation((cmd) =>
    cmd === "get_app_info" ? Promise.resolve(info) : Promise.resolve(undefined)
  );
  await act(async () => {
    root.render(withTooltip(<UpdateIndicator />));
  });
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

function chip(): HTMLElement | null {
  return container.querySelector("[data-testid='update-indicator']");
}

beforeEach(() => {
  resetAppInfoCache();
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("UpdateIndicator — live state only (#5559)", () => {
  it("shows nothing on an up-to-date release build", async () => {
    useAppStore.setState({ updateCheckState: "up-to-date", updateInfo: null });
    await render(RELEASE);
    expect(chip()).toBeNull();
    expect(container.textContent).not.toContain("0.1.0");
  });

  it("shows the available version, not the installed one, while an update is available", async () => {
    useAppStore.setState({ updateCheckState: "available", updateInfo: UPDATE });
    await render(RELEASE);
    expect(chip()?.textContent).toContain("Update v0.2.0");
    expect(chip()?.textContent).not.toContain("0.1.0");
    expect(container.querySelector("[data-testid='update-indicator-dot']")).not.toBeNull();
  });

  it("re-shows the update popup when clicked", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: UPDATE,
      updateNotificationDismissed: true,
    });
    await render(RELEASE);
    act(() => chip()!.click());
    expect(useAppStore.getState().updateNotificationDismissed).toBe(false);
  });

  it("keeps the develop badge on a develop build, without the version text", async () => {
    useAppStore.setState({ updateCheckState: "up-to-date", updateInfo: null });
    await render({ ...RELEASE, buildBranch: "develop" });
    expect(container.querySelector("[data-testid='develop-branch-badge']")).not.toBeNull();
    expect(chip()?.textContent).toBe("develop");
  });

  it("is not a focusable control when it has no update to show (#6155)", async () => {
    useAppStore.setState({ updateCheckState: "up-to-date", updateInfo: null });
    await render({ ...RELEASE, buildBranch: "develop" });
    const el = chip()!;
    expect(el.tagName).not.toBe("BUTTON");
    expect(el.hasAttribute("tabindex")).toBe(false);
    // Not inert: the develop badge is real content a screen reader still reads.
    expect(el.hasAttribute("inert")).toBe(false);
    expect(el.textContent).toBe("develop");
  });

  it("is a button while an update is available (#6155)", async () => {
    useAppStore.setState({ updateCheckState: "available", updateInfo: UPDATE });
    await render(RELEASE);
    expect(chip()?.tagName).toBe("BUTTON");
  });

  it("ranks as a warning only while there is an update to take (#8717)", async () => {
    useAppStore.setState({ updateCheckState: "available", updateInfo: UPDATE });
    await render(RELEASE);
    expect(chip()?.getAttribute("data-status-warning")).toBe("true");
  });

  it("lets a bare develop badge leave the bar early: no warning (#8717)", async () => {
    useAppStore.setState({ updateCheckState: "up-to-date", updateInfo: null });
    await render({ ...RELEASE, buildBranch: "develop" });
    expect(container.querySelector("[data-status-warning]")).toBeNull();
  });
});

describe("UpdateIndicator — follows the update (#6899)", () => {
  it("opens Settings ▸ Updates for a skipped version instead of a popup that never shows", async () => {
    seedSettings({ updates: { autoCheck: true, skippedVersion: "0.2.0" } });
    const openSettingsTab = vi.fn();
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: UPDATE,
      updateNotificationDismissed: true,
      openSettingsTab,
    });
    await render(RELEASE);
    expect(chip()?.textContent).toBe("Skipped v0.2.0");
    expect(tooltipOf(chip())).toBe("v0.2.0 skipped — click to review");
    expect(container.querySelector("[data-testid='update-indicator-dot']")).toBeNull();
    await act(async () => chip()!.click());
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "updates" });
  });

  it("shows the download progress", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: UPDATE,
      appUpdateInstall: { phase: "downloading", version: "0.2.0", downloaded: 21, total: 50 },
    });
    await render(RELEASE);
    expect(chip()?.textContent).toBe("Downloading 42%");
    expect(chip()?.getAttribute("data-state")).toBe("downloading");
  });

  it("says Restart to update once downloaded, and opens the popup instead of restarting", async () => {
    const restartToInstallUpdate = vi.fn(() => Promise.resolve());
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: UPDATE,
      updateNotificationDismissed: true,
      appUpdateInstall: { phase: "ready", version: "0.2.0", downloaded: 50, total: 50 },
      restartToInstallUpdate,
    });
    await render(RELEASE);
    expect(chip()?.textContent).toBe("Restart to update");
    expect(chip()?.className).toContain("update-indicator--ready");
    expect(tooltipOf(chip())).toBe(
      "termiHub v0.2.0 is downloaded and verified — click to review and restart"
    );
    await act(async () => chip()!.click());
    // A single click never closes the user's sessions.
    expect(restartToInstallUpdate).not.toHaveBeenCalled();
    expect(useAppStore.getState().updateNotificationDismissed).toBe(false);
  });

  it("cannot be clicked again while restarting", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: UPDATE,
      appUpdateInstall: { phase: "restarting", version: "0.2.0", downloaded: 50, total: 50 },
    });
    await render(RELEASE);
    expect(chip()?.textContent).toBe("Restarting…");
    expect((chip() as HTMLButtonElement).disabled).toBe(true);
  });
});
