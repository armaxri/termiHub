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

import { useAppStore } from "@/store/appStore";
import { bindRestoredRemoteEditor } from "@/store/restoredRemoteEditor";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";
import { RemoteEditorGate } from "./RemoteEditorGate";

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

describe("RemoteEditorGate (#7070)", () => {
  let container: HTMLDivElement;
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
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("waits for the connection without loading the file", () => {
    seed([waiting]);
    render();
    expect(q("body")).toBeNull();
    expect(q("remote-editor-waiting-ed")?.textContent).toContain("Waiting for");
    expect(bindRestoredRemoteEditor).not.toHaveBeenCalled();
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

  it("renders any other editor straight through", () => {
    seed([tab("ed", { editorMeta: { filePath: "/home/me/a.txt", isRemote: false } })]);
    render();
    expect(q("body")).toBeTruthy();
  });
});
