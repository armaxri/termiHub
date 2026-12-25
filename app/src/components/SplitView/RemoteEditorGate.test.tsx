import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  getSettings: vi.fn(() => Promise.resolve({ version: "1", externalConnectionFiles: [] })),
  saveSettings: vi.fn(() => Promise.resolve()),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/store/restoredRemoteEditor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/restoredRemoteEditor")>()),
  bindRestoredRemoteEditor: vi.fn(() => Promise.resolve("bound")),
}));

vi.mock("@/utils/connectSavedConnection", () => ({
  connectSavedConnection: vi.fn(() => Promise.resolve({})),
}));

import { useAppStore } from "@/store/appStore";
import { connectSavedConnection } from "@/utils/connectSavedConnection";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import type { SavedConnection } from "@/types/connection";
import { bindRestoredRemoteEditor } from "@/store/restoredRemoteEditor";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";
import { RemoteEditorGate } from "./RemoteEditorGate";
import { RAW_FILE, RAW_FILE_SHOWN } from "@/test/rawAddressFixture";

function tab(id: string, rest: Partial<TerminalTab>): TerminalTab {
  return {
    id,
    sessionId: null,
    title: id,
    connectionType: "local",
    contentType: "editor",
    config: { type: "local", config: {} },
    panelId: "p",
    isActive: false,
    ...rest,
  };
}

const waiting = tab("ed", {
  title: "app.conf",
  editorMeta: { filePath: "/etc/app.conf", isRemote: true, connectionId: "ssh-1" },
});

function seed(tabs: TerminalTab[]): void {
  const leaf: LeafPanel = { type: "leaf", id: "p", tabs, activeTabId: tabs[0].id };
  seedLayoutState({
    rootPanel: leaf,
    activePanelId: "p",
    tabGroups: [{ id: "g", name: "G", rootPanel: leaf, activePanelId: "p" }],
    activeTabGroupId: "g",
  });
}

setupConnectionsRegion();

function savedConn(id: string, type: string, config: Record<string, unknown>): SavedConnection {
  return { id, name: `Conn ${id}`, folderId: null, config: { type, config } };
}

function clickConnect(): void {
  const button = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === "Connect"
  );
  if (!button) throw new Error("no Connect button");
  act(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

let container: HTMLDivElement;

describe("RemoteEditorGate (#7070)", () => {
  let root: Root;
  const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
  const render = () =>
    act(() =>
      root.render(
        <RemoteEditorGate tabId="ed">
          <div data-testid="body" />
        </RemoteEditorGate>
      )
    );

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.mocked(bindRestoredRemoteEditor).mockClear();
    vi.mocked(connectSavedConnection).mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("waits for the connection without loading the file", () => {
    seedConnectionsRegion({ connections: [savedConn("ssh-1", "ssh", { host: "prod" })] });
    seed([waiting]);
    render();
    expect(q("body")).toBeNull();
    expect(q("remote-editor-waiting-ed")?.textContent).toContain("Waiting for");
    expect(bindRestoredRemoteEditor).not.toHaveBeenCalled();
  });

  it("names a file below a raw folder by its shown path (#7867)", () => {
    const raw = tab("ed", {
      title: "notes.txt",
      editorMeta: { filePath: RAW_FILE, isRemote: true, connectionId: "ssh-1" },
    });
    seedConnectionsRegion({ connections: [savedConn("ssh-1", "ssh", { host: "prod" })] });
    seed([raw]);
    render();
    const text = q("remote-editor-waiting-ed")?.textContent ?? "";
    expect(text).toContain(`${RAW_FILE_SHOWN} opens once`);
    expect(text).not.toContain("\u0000");
  });

  it("shows the opening state of a raw file by its shown path (#7867)", () => {
    const raw = tab("ed", {
      title: "notes.txt",
      editorMeta: { filePath: RAW_FILE, isRemote: true, connectionId: "ssh-1" },
    });
    const browser = tab("fb", {
      contentType: "file-browser",
      connectionType: "ssh",
      connectionId: "ssh-1",
      sessionId: "s-9",
    });
    seed([raw, browser]);
    render();
    const text = q("remote-editor-waiting-ed")?.textContent ?? "";
    expect(text).toContain(`Opening ${RAW_FILE_SHOWN}`);
    expect(text).not.toContain("\u0000");
  });

  it("binds the tab once a session of its connection is connected", () => {
    seed([waiting]);
    render();
    const browser = tab("fb", {
      contentType: "file-browser",
      connectionType: "ssh",
      connectionId: "ssh-1",
      sessionId: "s-9",
    });
    act(() => seed([waiting, browser]));
    expect(bindRestoredRemoteEditor).toHaveBeenCalledWith("ed");
  });

  it("warns before connecting an insecure FTP connection, as the sidebar does", () => {
    seedConnectionsRegion({
      connections: [savedConn("ssh-1", "ftp", { host: "f", tlsMode: "none" })],
    });
    seed([waiting]);
    render();
    clickConnect();
    expect(document.querySelector('[data-testid="insecure-ftp-warning"]')).not.toBeNull();
    expect(connectSavedConnection).not.toHaveBeenCalled();
  });

  it("connects a connection that needs no warning at once", () => {
    seedConnectionsRegion({ connections: [savedConn("ssh-1", "ssh", { host: "prod" })] });
    seed([waiting]);
    render();
    clickConnect();
    expect(document.querySelector('[data-testid="insecure-ftp-warning"]')).toBeNull();
    expect(connectSavedConnection).toHaveBeenCalledTimes(1);
  });

  it("offers Close tab while it waits, which closes the tab (#8665)", () => {
    seedConnectionsRegion({ connections: [savedConn("ssh-1", "ssh", { host: "prod" })] });
    seed([waiting]);
    render();
    const close = q("remote-editor-close-ed") as HTMLButtonElement;
    expect(close.textContent).toBe("Close tab");
    act(() => close.click());
    expect(q("remote-editor-waiting-ed")).toBeNull();
  });

  it("says a tab whose connection was deleted can't reopen, with Close tab (#8665)", () => {
    seed([waiting]);
    render();
    expect(q("remote-editor-waiting-ed")).toBeNull();
    const orphaned = q("remote-editor-orphaned-ed");
    expect(orphaned?.textContent).toContain(
      "/etc/app.conf can't reopen: its connection was deleted"
    );
    // No Connect: there is nothing left to connect.
    const labels = Array.from(container.querySelectorAll("button")).map((b) => b.textContent);
    expect(labels).toEqual(["Close tab"]);
  });

  it("renders any other editor straight through", () => {
    seed([tab("ed", { editorMeta: { filePath: "/home/me/a.txt", isRemote: false } })]);
    render();
    expect(q("body")).toBeTruthy();
  });
});
