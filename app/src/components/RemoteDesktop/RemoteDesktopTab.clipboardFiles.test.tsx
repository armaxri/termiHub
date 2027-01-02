/**
 * Delayed-render paste of remote-copied files (#1804 macOS, #1814 Windows,
 * #1815/#1847 Linux): opening the clipboard panel lists the files the remote
 * copied under "Files", and "Copy files to this computer" binds them onto the host
 * OS clipboard and confirms "N file(s) copied" in the open panel (#4004,
 * #9887: in place, not in a toast).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import type { RemoteDesktopSession } from "@/hooks/useRemoteDesktopSession";
import type { RemoteClipboardFile } from "@/types/remoteDesktop";
import { remoteDesktopGetClipboard } from "@/services/api";
import { RemoteDesktopTab } from "./RemoteDesktopTab";
import { getByRole } from "@/test/accessibleRoles";

const hoisted = vi.hoisted(() => ({
  session: null as unknown as RemoteDesktopSession,
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/hooks/useRemoteDesktopSession", () => ({
  useRemoteDesktopSession: () => hoisted.session,
}));

vi.mock("./RemoteDesktopCanvas", () => ({
  RemoteDesktopCanvas: () => <div data-testid="remote-desktop-canvas" />,
}));

vi.mock("./RemoteDesktopClipboardImage", () => ({
  RemoteDesktopClipboardImage: () => null,
}));

vi.mock("@/services/api", () => ({
  claimSession: vi.fn(() => Promise.resolve(null)),
  releaseSession: vi.fn(() => Promise.resolve(true)),
  remoteDesktopGetClipboard: vi.fn(() => Promise.resolve(null)),
  remoteDesktopFileChannel: vi.fn(() =>
    Promise.resolve({ status: "unavailable", reason: "noRoute" })
  ),
  remoteDesktopMonitorLayout: vi.fn(() => Promise.resolve([])),
}));

vi.mock("sonner", () => ({
  toast: {
    success: hoisted.toastSuccess,
    info: hoisted.toastInfo,
    error: hoisted.toastError,
  },
}));

const SID = "rd-files";

function file(index: number, name: string, isDir = false): RemoteClipboardFile {
  return { index, name, isDir, relativePath: null, size: isDir ? null : 42 };
}

function fakeSession(files: RemoteClipboardFile[], bound: number): RemoteDesktopSession {
  return {
    sessionId: SID,
    state: "active",
    reconnectAttempt: 0,
    nextAttemptAt: null,
    message: null,
    errorKind: "other",
    aborted: false,
    remoteClipboard: null,
    certPrompt: null,
    respondCert: vi.fn(),
    viewOnly: false,
    scaleMode: "fit",
    fixedResolution: false,
    multiMonitor: false,
    monitorLayoutVersion: 0,
    sendInput: vi.fn(),
    releaseInput: vi.fn(),
    resize: vi.fn(),
    sendClipboard: vi.fn(),
    remoteClipboardFiles: vi.fn(async () => files),
    bindClipboardFiles: vi.fn(async () => bound),
    reconnect: vi.fn(),
    cancelConnect: vi.fn(),
    cancelReconnect: vi.fn(),
    retryReconnectNow: vi.fn(),
    disconnect: vi.fn(),
    awaitingFirstFrame: false,
    noteFirstFrame: vi.fn(),
    noteFirstFrameTimedOut: vi.fn(),
    fullFrameError: null,
    fullFrameRequests: 0,
    requestFullFrameAgain: vi.fn(),
  };
}

let container: HTMLDivElement;
let root: Root;
let tabId: string;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  hoisted.toastSuccess.mockReset();
  hoisted.toastInfo.mockReset();
  hoisted.toastError.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  tabId = useAppStore
    .getState()
    .addTab(
      "Mock RD",
      "mock-remote-desktop",
      { type: "mock-remote-desktop", config: { host: "mock.local" } },
      { contentType: "remote-desktop" }
    );
  act(() => useAppStore.getState().setTabSessionId(tabId, SID));
  useAppStore.setState({ windowLabel: "main", sessionOwners: { [SID]: "main" } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const byTestId = <T extends HTMLElement = HTMLElement>(id: string) =>
  container.querySelector<T>(`[data-testid='${id}']`);

/** Render the tab with `files` on the remote clipboard and open the panel. */
async function openPanel(files: RemoteClipboardFile[], bound = files.length) {
  hoisted.session = fakeSession(files, bound);
  act(() => root.render(withTooltip(<RemoteDesktopTab tabId={tabId} isVisible />)));
  const toggle = byTestId<HTMLButtonElement>("remote-desktop-clipboard-btn");
  if (!toggle) throw new Error("clipboard toggle not rendered");
  await act(async () => {
    toggle.click();
    await Promise.resolve();
  });
  expect(byTestId("remote-desktop-clipboard-panel")).not.toBeNull();
}

/** Click "Copy files to this computer" and let the async bind settle. */
async function clickCopy() {
  const copy = byTestId<HTMLButtonElement>("remote-desktop-clipboard-copy-files");
  if (!copy) throw new Error("copy button not rendered");
  await act(async () => {
    copy.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("RemoteDesktopTab — remote clipboard files (#1804/#1814/#1815)", () => {
  it("lists the remote-copied files under 'Files', folders with the folder glyph", async () => {
    await openPanel([file(0, "report.pdf"), file(1, "photos", true), file(2, "naïve 日本.txt")]);
    expect(hoisted.session.remoteClipboardFiles).toHaveBeenCalledTimes(1);

    const section = byTestId("remote-desktop-clipboard-files");
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain("Files");
    const names = Array.from(section?.querySelectorAll(".rd-clipboard__file") ?? []).map(
      (el) => el.textContent
    );
    expect(names).toEqual(["report.pdf", "photos", "naïve 日本.txt"]);
    const folderRow = section?.querySelectorAll(".rd-clipboard__file")[1];
    expect(folderRow?.querySelector(".file-browser__icon--folder")).not.toBeNull();
    expect(byTestId("remote-desktop-clipboard-copy-files")?.textContent).toContain(
      "Copy files to this computer"
    );
  });

  it("hides the section when the remote copied no files", async () => {
    await openPanel([]);
    expect(byTestId("remote-desktop-clipboard-files")).toBeNull();
    expect(byTestId("remote-desktop-clipboard-copy-files")).toBeNull();
  });

  it("binds the files to the host clipboard and confirms 'N files copied' in place", async () => {
    await openPanel([file(0, "a.txt"), file(1, "b.txt")]);
    await clickCopy();
    expect(hoisted.session.bindClipboardFiles).toHaveBeenCalledTimes(1);
    expect(byTestId("remote-desktop-clipboard-files-status")?.textContent).toBe(
      "2 files copied to this computer — paste into any app"
    );
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
  });

  it("uses the singular for one file", async () => {
    await openPanel([file(0, "only.txt")]);
    await clickCopy();
    expect(byTestId("remote-desktop-clipboard-files-status")?.textContent).toBe(
      "1 file copied to this computer — paste into any app"
    );
  });

  it("reports in place when nothing could be bound", async () => {
    await openPanel([file(0, "gone.txt")], 0);
    await clickCopy();
    expect(byTestId("remote-desktop-clipboard-files-status")?.textContent).toBe(
      "No remote files to paste"
    );
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
    expect(hoisted.toastInfo).not.toHaveBeenCalled();
  });

  it("shows a persistent error when the remote clipboard cannot be read (#4333)", async () => {
    vi.mocked(remoteDesktopGetClipboard).mockRejectedValueOnce({
      code: "session_gone",
      message: "session closed",
    });
    await openPanel([]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(hoisted.toastError).toHaveBeenCalledWith(
      "Couldn't read the remote clipboard",
      expect.objectContaining({ description: "session closed", duration: Infinity })
    );
  });
});

describe("RemoteDesktopTab — clipboard text box name (#4351)", () => {
  it("renders the clipboard text through ui/Textarea with an accessible name", async () => {
    await openPanel([]);
    const textbox = getByRole("textbox", "Clipboard text", container);
    expect(textbox).toBe(byTestId("remote-desktop-clipboard-text"));
    expect(textbox.classList.contains("ui-textarea")).toBe(true);
  });
});
