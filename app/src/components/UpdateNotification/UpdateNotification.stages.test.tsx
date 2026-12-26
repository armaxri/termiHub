/**
 * #8575: the update popup follows the update (available → downloading →
 * ready), renders its notes as formatted text, and stays away while Settings ▸
 * Updates is on screen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { flushAsync as flush } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { openExternalUrl } from "@/services/openExternalUrl";
import { useAppStore } from "@/store/appStore";
import { UpdateNotification, updateAnnouncement, updatePopupTitle } from "./UpdateNotification";
import { useMarkUpdatePageOnScreen } from "./updatePageOnScreen";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import type { UpdateInfo } from "@/types/connection";

vi.mock("@/services/openExternalUrl", () => ({
  openExternalUrl: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return { ...actual, getAppInfo: vi.fn(() => Promise.resolve({ version: "1.0.0" })) };
});

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const IN_APP: UpdateInfo = {
  available: true,
  latestVersion: "2.0.0",
  releaseUrl: "https://example.com/release",
  releaseNotes:
    "## What's Changed\n* feat(ssh): faster reconnects by @someone in https://github.com/o/r/pull/8100",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "inApp",
};

let container: HTMLDivElement;
let root: Root;

function byTestId(id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

function setPhase(phase: "idle" | "downloading" | "ready", version = "2.0.0") {
  useAppStore.setState({
    appUpdateInstall: {
      phase,
      version: phase === "idle" ? null : version,
      downloaded: 42,
      total: 100,
    },
  });
}

setupSettingsRegion();

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({
    updateInfo: IN_APP,
    updateNotificationDismissed: false,
    appUpdateFailure: null,
    dismissUpdateNotification: vi.fn(),
  });
  setPhase("idle");
  seedSettings({ updates: { autoCheck: true, skippedVersion: undefined } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(node = <UpdateNotification />) {
  await act(async () => {
    root.render(node);
  });
  await flush();
}

describe("popup stages (#8575)", () => {
  it("offers Skip and the downloads page while the update is only available", async () => {
    await render();
    expect(byTestId("update-notification")!.textContent).toContain("termiHub v2.0.0 is available");
    expect(byTestId("update-notification-skip")).not.toBeNull();
    expect(byTestId("update-notification-open-downloads")).not.toBeNull();
    expect(byTestId("update-notification-later")).toBeNull();
  });

  it("offers no Skip and no downloads page while downloading (#9111)", async () => {
    setPhase("downloading");
    await render();
    expect(byTestId("update-notification-install-progress")).not.toBeNull();
    expect(byTestId("update-notification-skip")).toBeNull();
    // A second, manual install of the same version is never invited.
    expect(byTestId("update-notification-open-downloads")).toBeNull();
  });

  it("names its download button Retry download after a dropped download (#9111)", async () => {
    useAppStore.setState({
      appUpdateFailure: { kind: "network", message: "reset", version: "2.0.0" },
    });
    await render();
    expect(byTestId("update-notification-install-download")!.textContent).toBe("Retry download");
    // The downloads page is back once the download failed.
    expect(byTestId("update-notification-open-downloads")).not.toBeNull();
  });

  it("keeps Download and install for a failure of another version", async () => {
    useAppStore.setState({
      appUpdateFailure: { kind: "network", message: "reset", version: "1.9.0" },
    });
    await render();
    expect(byTestId("update-notification-install-download")!.textContent).toBe(
      "Download and install"
    );
  });

  it("says ready to install and offers only Restart and Later once verified", async () => {
    setPhase("ready");
    await render();
    const title = container.querySelector("#update-notification-title")!;
    expect(title.textContent).toBe("termiHub v2.0.0 is ready to install");
    expect(byTestId("update-notification-ready")).not.toBeNull();
    expect(byTestId("update-notification-install-restart")).not.toBeNull();
    expect(byTestId("update-notification-skip")).toBeNull();
    expect(byTestId("update-notification-open-downloads")).toBeNull();

    await act(async () => byTestId("update-notification-later")!.click());
    expect(useAppStore.getState().dismissUpdateNotification).toHaveBeenCalled();
  });

  it("ignores an install state of another version", async () => {
    setPhase("ready", "1.9.0");
    await render();
    expect(byTestId("update-notification-skip")).not.toBeNull();
    expect(byTestId("update-notification-later")).toBeNull();
  });

  it("titles and announces each stage", () => {
    expect(updatePopupTitle(IN_APP, "available")).toBe("termiHub v2.0.0 is available");
    expect(updatePopupTitle(IN_APP, "ready")).toBe("termiHub v2.0.0 is ready to install");
    expect(updatePopupTitle({ ...IN_APP, isSecurity: true }, "ready")).toBe(
      "Security update: termiHub v2.0.0 is ready to install"
    );
    expect(updateAnnouncement(IN_APP, null, "ready")).toBe(
      "termiHub v2.0.0 is ready to install. Restart termiHub to finish."
    );
  });
});

describe("popup release notes (#8575)", () => {
  it("renders the notes as formatted text with a link, never raw markdown", async () => {
    await render();
    const toggle = byTestId("update-notification-whats-new")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => toggle.click());
    await flush();

    const notes = byTestId("update-notification-notes")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe(notes.id);
    expect(notes.querySelector("pre")).toBeNull();
    expect(notes.textContent).not.toMatch(/##|@someone|https:\/\//);
    expect(notes.querySelector("[role=heading]")!.textContent).toBe("What's Changed");

    const link = notes.querySelector("a")!;
    // The shared opens-in-browser mark says where it goes (#9137).
    expect(link.textContent).toBe("#8100 (opens in browser)");
    await act(async () => link.click());
    await flush();
    expect(vi.mocked(openExternalUrl)).toHaveBeenCalledWith("https://github.com/o/r/pull/8100");
  });
});

/** Stands in for Settings ▸ Updates being on screen. */
function UpdatesPage({ active }: { active: boolean }) {
  useMarkUpdatePageOnScreen(active);
  return null;
}

describe("popup and Settings ▸ Updates (#8575)", () => {
  it("stays hidden while the Updates page is on screen, and returns after", async () => {
    await render(
      <>
        <UpdatesPage active={true} />
        <UpdateNotification />
      </>
    );
    expect(byTestId("update-notification")).toBeNull();

    await render(
      <>
        <UpdatesPage active={false} />
        <UpdateNotification />
      </>
    );
    expect(byTestId("update-notification")).not.toBeNull();
  });
});
