/**
 * Accessibility of the update popup (#7172).
 *
 * The popup is a non-modal named region, not an `alertdialog`: it never takes
 * focus when it appears, it is announced once, politely, through the app
 * announcer, F6 enters it on its primary action, and Escape inside it
 * dismisses it and returns focus to where it came from.
 */
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushAsync as flush } from "@/test/flushAsync";
import { checkA11y } from "@/test/axe";
import { useAppStore } from "@/store/appStore";
import { announce } from "@/services/announcer";
import { cycleLandmarkFocus } from "@/services/landmarkFocus";
import { installFocusRecovery } from "@/services/focusRecovery";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import type { UpdateInfo } from "@/types/connection";
import { UpdateNotification, updateAnnouncement } from "./UpdateNotification";

vi.mock("@/services/openExternalUrl", () => ({ openExternalUrl: vi.fn(() => Promise.resolve()) }));
vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return { ...actual, getAppInfo: vi.fn(() => Promise.resolve({ version: "1.0.0" })) };
});
vi.mock("@/services/announcer", () => ({ announce: vi.fn() }));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const mockedAnnounce = vi.mocked(announce);

const STABLE: UpdateInfo = {
  available: true,
  latestVersion: "2.0.0",
  releaseUrl: "https://example.com/release",
  releaseNotes: "Fixed things.",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
} as UpdateInfo;

const SECURITY: UpdateInfo = { ...STABLE, latestVersion: "2.0.1", isSecurity: true };

let shell: HTMLDivElement;
let container: HTMLDivElement;
let root: Root;
let dismiss: ReturnType<typeof vi.fn<() => void>>;

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const popup = () => byTestId("update-notification");

setupSettingsRegion();

beforeEach(() => {
  vi.clearAllMocks();
  dismiss = vi.fn<() => void>(() => useAppStore.setState({ updateNotificationDismissed: true }));
  useAppStore.setState({
    updateInfo: STABLE,
    updateNotificationDismissed: false,
    appUpdateFailure: null,
    dismissUpdateNotification: dismiss,
  });
  seedSettings({ updates: { autoCheck: true, skippedVersion: undefined } });
  // A minimal shell: a terminal area to type in and a status bar.
  shell = document.createElement("div");
  shell.innerHTML = `
    <main class="terminal-view"><textarea id="terminal-input"></textarea></main>
    <footer class="status-bar"><button id="status-window">Window 1</button></footer>`;
  document.body.appendChild(shell);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  shell.remove();
});

async function render() {
  await act(async () => {
    root.render(<UpdateNotification />);
  });
  await flush();
}

function pressEscape(target: Element) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

describe("update popup semantics (#7172)", () => {
  it("is a named, described, non-modal region — not an alertdialog", async () => {
    await render();
    const el = popup()!;
    expect(el.getAttribute("role")).toBe("region");
    expect(el.hasAttribute("aria-modal")).toBe(false);
    const title = document.getElementById(el.getAttribute("aria-labelledby")!);
    expect(title?.textContent).toBe("termiHub v2.0.0 is available");
    const description = document.getElementById(el.getAttribute("aria-describedby")!);
    expect(description?.textContent).toBe("You are running v1.0.0");
  });

  it("has no axe violations", async () => {
    await render();
    expect(await checkA11y(popup()!)).toHaveNoViolations();
  });

  it("has no axe violations for a security update", async () => {
    useAppStore.setState({ updateInfo: SECURITY });
    await render();
    expect(await checkA11y(popup()!)).toHaveNoViolations();
  });

  it("does not take focus from the terminal when it appears", async () => {
    const input = document.getElementById("terminal-input")!;
    input.focus();
    await render();
    expect(popup()).not.toBeNull();
    expect(document.activeElement).toBe(input);
  });
});

describe("update popup announcement (#7172)", () => {
  it("announces the update once, politely, with the key that reaches it", async () => {
    await render();
    expect(mockedAnnounce).toHaveBeenCalledTimes(1);
    const [message, politeness] = mockedAnnounce.mock.calls[0];
    expect(message).toMatch(/^termiHub v2\.0\.0 is available\. Press .*F6 to reach it\.$/);
    expect(politeness).toBe("polite");

    // A re-render with the same update is not announced again.
    await render();
    expect(mockedAnnounce).toHaveBeenCalledTimes(1);
  });

  it("announces a security update as one, still politely", async () => {
    useAppStore.setState({ updateInfo: SECURITY });
    await render();
    expect(mockedAnnounce).toHaveBeenCalledTimes(1);
    const [message, politeness] = mockedAnnounce.mock.calls[0];
    expect(message).toMatch(/^Security update: termiHub v2\.0\.1 is available\./);
    expect(message).toMatch(/strongly recommended/);
    expect(politeness).toBe("polite");
  });

  it("announces a newly offered version", async () => {
    await render();
    await act(async () => {
      useAppStore.setState({ updateInfo: { ...STABLE, latestVersion: "2.1.0" } });
    });
    expect(mockedAnnounce).toHaveBeenCalledTimes(2);
    expect(mockedAnnounce.mock.calls[1][0]).toMatch(/v2\.1\.0/);
  });

  it("announces nothing while the popup is dismissed", async () => {
    useAppStore.setState({ updateNotificationDismissed: true });
    await render();
    expect(popup()).toBeNull();
    expect(mockedAnnounce).not.toHaveBeenCalled();
  });

  it("announces nothing for a version the user skipped", async () => {
    seedSettings({ updates: { autoCheck: true, skippedVersion: "2.0.0" } });
    await render();
    expect(popup()).toBeNull();
    expect(mockedAnnounce).not.toHaveBeenCalled();
  });

  it("leaves out the key hint when region focus is unbound", () => {
    expect(updateAnnouncement(STABLE, null)).toBe("termiHub v2.0.0 is available.");
  });
});

describe("update popup keyboard (#7172)", () => {
  it("is reached with F6 from the terminal area, on its primary action", async () => {
    await render();
    document.getElementById("terminal-input")!.focus();
    expect(cycleLandmarkFocus(1)).toBe("update-notice");
    expect(document.activeElement).toBe(byTestId("update-notification-open-downloads"));
  });

  it("Escape inside dismisses it and returns focus to where it came from", async () => {
    await render();
    const input = document.getElementById("terminal-input")!;
    input.focus();
    act(() => {
      cycleLandmarkFocus(1);
    });
    const open = byTestId("update-notification-open-downloads")!;
    expect(document.activeElement).toBe(open);

    pressEscape(open);
    expect(dismiss).toHaveBeenCalledTimes(1);
    await flush();
    expect(popup()).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("Escape falls back to the terminal area when the previous element is gone", async () => {
    // The app-wide focus recovery answers the notice's request (#8590).
    const uninstall = installFocusRecovery();
    onTestFinished(uninstall);
    await render();
    const status = document.getElementById("status-window")!;
    status.focus();
    act(() => {
      cycleLandmarkFocus(-1);
    });
    expect(popup()!.contains(document.activeElement)).toBe(true);
    status.remove();

    pressEscape(document.activeElement!);
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(document.getElementById("terminal-input"));
  });

  it("ignores other keys and an Escape another handler already took", async () => {
    await render();
    const open = byTestId("update-notification-open-downloads")!;
    act(() => {
      open.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const handled = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    handled.preventDefault();
    act(() => {
      open.dispatchEvent(handled);
    });
    expect(dismiss).not.toHaveBeenCalled();
  });
});
