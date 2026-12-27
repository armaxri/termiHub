/**
 * A terminal-less file-browser tab under the tab session rules (#9550): its
 * pane reports its state to the store, and the tab menus' Disconnect and
 * Reconnect reach it through the pane session controls, as a remote
 * desktop's do (#9542).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { FileBrowserTab } from "./FileBrowserTab";
import { closeTerminal, createTerminal, cancelConnecting } from "@/services/api";
import { paneSessionControls } from "@/services/paneSessionControls";
import { disconnectTab, runSessionMenuAction } from "./useTerminalTabMenuState";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import { checkA11y } from "@/test/axe";

vi.mock("@/services/api", () => ({
  createTerminal: vi.fn(() => Promise.resolve("ftp-session-1")),
  closeTerminal: vi.fn(() => Promise.resolve()),
  cancelConnecting: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("@/utils/frontendLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/frontendLog")>()),
  frontendLog: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

const mockedCreateTerminal = vi.mocked(createTerminal);
const mockedCloseTerminal = vi.mocked(closeTerminal);
const mockedCancelConnecting = vi.mocked(cancelConnecting);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  mockedCreateTerminal.mockResolvedValue("ftp-session-1");
  useAppStore.setState(useAppStore.getInitialState());
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  container.remove();
});

function addFileBrowserTab(): string {
  return useAppStore
    .getState()
    .addTab(
      "My FTP Server",
      "ftp",
      { type: "ftp", config: { host: "ftp.example.com" } },
      { contentType: "file-browser" }
    );
}

function tabSessionId(tabId: string): string | null {
  return (
    getAllLeaves(layoutState().rootPanel)
      .flatMap((l) => l.tabs)
      .find((t) => t.id === tabId)?.sessionId ?? null
  );
}

const stateOf = (tabId: string) => useAppStore.getState().fileBrowserTabStates[tabId];

async function mount(tabId: string): Promise<void> {
  await act(async () => {
    root.render(React.createElement(FileBrowserTab, { tabId, isVisible: true }));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("file-browser tab session state (#9550)", () => {
  it("reports connecting, then connected, and clears it on unmount", async () => {
    let resolve: (id: string) => void = () => {};
    mockedCreateTerminal.mockReturnValueOnce(new Promise<string>((r) => (resolve = r)));
    const tabId = addFileBrowserTab();
    await mount(tabId);
    expect(stateOf(tabId)).toBe("connecting");

    await act(async () => resolve("ftp-session-1"));
    expect(stateOf(tabId)).toBe("connected");

    act(() => root.unmount());
    expect(stateOf(tabId)).toBeUndefined();
    expect(paneSessionControls(tabId)).toBeUndefined();
    root = createRoot(container);
  });

  it("reports a failed connect", async () => {
    mockedCreateTerminal.mockRejectedValueOnce({ code: "connection_refused", message: "nope" });
    const tabId = addFileBrowserTab();
    await mount(tabId);
    expect(stateOf(tabId)).toBe("failed");
  });
});

describe("the tab menus' Disconnect and Reconnect on a file browser (#9550)", () => {
  it("Disconnect closes the session, keeps the tab and rests on Session ended", async () => {
    const tabId = addFileBrowserTab();
    await mount(tabId);
    expect(tabSessionId(tabId)).toBe("ftp-session-1");

    act(() => disconnectTab(tabId));

    expect(mockedCloseTerminal).toHaveBeenCalledWith("ftp-session-1");
    expect(tabSessionId(tabId)).toBeNull();
    expect(stateOf(tabId)).toBe("ended");
    const ended = container.querySelector("[data-testid='file-browser-tab-ended']");
    expect(ended).not.toBeNull();
    expect(container.textContent).toContain("Session ended");
    expect(
      container.querySelector("[data-testid='file-browser-tab-ended-cause']")?.textContent
    ).toBe("You disconnected this session.");
    expect(container.querySelector("[data-testid='file-browser-tab-reconnect']")).not.toBeNull();
  });

  it("the ended screen passes an axe check", async () => {
    vi.useRealTimers();
    const tabId = addFileBrowserTab();
    await mount(tabId);
    act(() => disconnectTab(tabId));
    await checkA11y(container);
  });

  it("Reconnect from the menu connects afresh after a Disconnect", async () => {
    const tabId = addFileBrowserTab();
    await mount(tabId);
    act(() => disconnectTab(tabId));
    mockedCreateTerminal.mockResolvedValueOnce("ftp-session-2");

    await act(async () => runSessionMenuAction(tabId, "reconnect"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockedCreateTerminal).toHaveBeenCalledTimes(2);
    expect(tabSessionId(tabId)).toBe("ftp-session-2");
    expect(stateOf(tabId)).toBe("connected");
  });

  it("Reconnect from the menu retries a failed connect", async () => {
    mockedCreateTerminal.mockRejectedValueOnce({ code: "connection_refused", message: "nope" });
    const tabId = addFileBrowserTab();
    await mount(tabId);
    expect(stateOf(tabId)).toBe("failed");

    await act(async () => runSessionMenuAction(tabId, "reconnect"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockedCreateTerminal).toHaveBeenCalledTimes(2);
    expect(stateOf(tabId)).toBe("connected");
  });

  it("Reconnect does nothing while the session is up", async () => {
    const tabId = addFileBrowserTab();
    await mount(tabId);
    await act(async () => runSessionMenuAction(tabId, "reconnect"));
    expect(mockedCreateTerminal).toHaveBeenCalledOnce();
    expect(mockedCloseTerminal).not.toHaveBeenCalled();
  });

  it("Disconnect while connecting aborts the connect", async () => {
    mockedCreateTerminal.mockReturnValueOnce(new Promise<string>(() => {}));
    const tabId = addFileBrowserTab();
    await mount(tabId);

    act(() => disconnectTab(tabId));

    expect(mockedCancelConnecting).toHaveBeenCalledOnce();
    expect(stateOf(tabId)).toBe("failed");
    expect(container.textContent).toContain("Connection aborted");
  });

  it("does not reach the terminal's store actions", async () => {
    const disconnectTerminal = vi.fn();
    useAppStore.setState({ disconnectTerminal });
    const tabId = addFileBrowserTab();
    await mount(tabId);
    act(() => disconnectTab(tabId));
    expect(disconnectTerminal).not.toHaveBeenCalled();
  });
});
