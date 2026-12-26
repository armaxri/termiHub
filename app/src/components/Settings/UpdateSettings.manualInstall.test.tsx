/**
 * #7040: Settings ▸ Updates when the update found can't be installed in place.
 * The page says why and what to do, shows the release notes, labels the dot,
 * and shows every time in the one date-time format.
 */
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import type { UpdateInfo } from "@/types/connection";
import { formatDateTime } from "@/utils/formatters";
import { UpdateSettings } from "./UpdateSettings";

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

/** What the product run's `no-key` surface found: v99.0.0, no updater key. */
const NO_KEY: UpdateInfo = {
  available: true,
  latestVersion: "99.0.0",
  releaseUrl: "https://github.com/armaxri/termiHub/releases/tag/v99.0.0",
  releaseNotes: "- Faster reconnects",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "releasePage",
  releasePageReason: "noUpdaterKey",
};

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(<UpdateSettings />);
  });
}

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

setupSettingsRegion();

describe("UpdateSettings — an update this build installs by hand (#7040)", () => {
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

  it("marks Open downloads page as opening the browser (#9112)", async () => {
    useAppStore.setState({ updateCheckState: "available", updateInfo: NO_KEY });
    await render();
    const btn = query("update-open-downloads");
    expect(btn?.querySelector("[data-testid='external-mark']")).not.toBeNull();
    expect(btn?.textContent).toContain("(opens in browser)");
  });

  it("says why there is no in-app install, what to do and that settings are kept", async () => {
    useAppStore.setState({ updateCheckState: "available", updateInfo: NO_KEY });
    await render();
    expect(query("update-install-download")).toBeNull();
    expect(query("update-open-downloads")?.className).toContain("ui-btn--primary");
    expect(query("update-install-hint")?.textContent).toBe(
      "This build isn't signed for in-app updates, so it can't install them itself. Download v99.0.0 and install it over this one. Your connections and settings are kept."
    );
  });

  it("gives the dot a word, keeping the version itself in the value", async () => {
    useAppStore.setState({ updateCheckState: "available", updateInfo: NO_KEY });
    await render();
    expect(query("update-latest-version")?.textContent).toBe("v99.0.0");
    expect(query("update-latest-version-label")?.textContent).toBe("available");
    expect(query("update-latest-version")?.parentElement?.textContent).toBe("v99.0.0available");
  });

  it("keeps the Security badge on a security update", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: { ...NO_KEY, isSecurity: true },
    });
    await render();
    expect(query("update-latest-version")?.parentElement?.textContent).toBe(
      "v99.0.0availableSecurity"
    );
  });

  it("shows the release notes in place under “What's new” (#8575)", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: { ...NO_KEY, releaseNotes: "## Fixes\n- See https://github.com/o/r/pull/7" },
    });
    await render();
    const toggle = query("update-whats-new") as HTMLButtonElement;
    expect(toggle.textContent).toBe("What's new in v99.0.0");
    expect(query("update-whats-new-notes")).toBeNull();
    await act(async () => {
      toggle.click();
    });
    // The same formatted view as the popup: no browser, no raw markdown.
    const notes = query("update-whats-new-notes")!;
    expect(mockedOpenUrl).not.toHaveBeenCalled();
    expect(toggle.textContent).toBe("Hide what's new");
    expect(notes.className).toBe("release-notes");
    expect(notes.textContent).not.toMatch(/##|https:\/\//);
    await act(async () => {
      notes.querySelector("a")!.click();
    });
    expect(mockedOpenUrl).toHaveBeenCalledWith("https://github.com/o/r/pull/7");
  });

  it("offers no “What's new” for a release without notes", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: { ...NO_KEY, releaseNotes: "  " },
    });
    await render();
    expect(query("update-whats-new")).toBeNull();
  });

  it("explains a develop build in its own words, with the dot labelled", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: {
        ...NO_KEY,
        channel: "develop",
        latestVersion: "0e3504c",
        buildCommit: "0e3504c",
        releasePageReason: "notStableChannel",
      },
    });
    await render();
    expect(container.textContent).toContain("New build available:");
    expect(query("update-install-hint")?.textContent).toBe(
      "Develop builds don't install updates themselves. Download the newer build and install it over this one. Your connections and settings are kept."
    );
    expect(query("update-whats-new")?.textContent).toBe("What's new in this build");
  });

  it("shows no manual-install hint while the update installs in place", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: { ...NO_KEY, installMethod: "inApp", releasePageReason: undefined },
    });
    await render();
    expect(query("update-install-download")).not.toBeNull();
    expect(query("update-install-hint")).toBeNull();
  });

  it("falls back to the downloads page with the hint when the backend says `unavailable`", async () => {
    useAppStore.setState({
      updateCheckState: "available",
      updateInfo: { ...NO_KEY, installMethod: "inApp", releasePageReason: undefined },
      appUpdateFailure: {
        kind: "unavailable",
        message: "In-app update is not available: this install type has no in-app update",
        version: "99.0.0",
      },
    });
    await render();
    expect(query("update-install-download")).toBeNull();
    expect(query("update-open-downloads")?.className).toContain("ui-btn--primary");
    expect(query("update-install-hint")?.textContent).toBe(
      "This build can't install updates itself. Download v99.0.0 and install it over this one. Your connections and settings are kept."
    );
  });

  it("shows Last checked in the same format as the build date", async () => {
    seedSettings({ updates: { autoCheck: true, lastCheckTime: "2026-12-09T00:14:18Z" } });
    await render();
    const shown = query("update-last-checked")?.textContent;
    expect(shown).toBe(formatDateTime("2026-12-09T00:14:18Z"));
    expect(shown).toContain("Dec");
    expect(shown).not.toMatch(/\d+\/\d+\/\d+/);
  });
});
