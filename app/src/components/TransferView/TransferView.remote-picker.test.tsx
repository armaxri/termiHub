/**
 * The transfer view's Remote connection picker (#9290): twin tabs read as the
 * tab strip shows them, each option carries the tab's connection icon and
 * whose files it browses, and a remote desktop with a ready file route backs
 * the remote pane through its side channel.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { FileEntry } from "@/types/connection";

const api = vi.hoisted(() => ({
  getHomeDir: vi.fn(),
  localListDir: vi.fn(),
  sessionListFiles: vi.fn(),
  sessionSupportsTransferQueue: vi.fn(),
  remoteDesktopOpenFileBrowser: vi.fn(),
}));
vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return { ...actual, ...api };
});
vi.mock("@/services/paneTransfer", () => ({
  copyBetweenPanes: vi.fn(),
  probeKeepsRawNames: vi.fn(async () => false),
}));
vi.mock("@/store/useProjectedTransfers", () => ({
  useProjectedTransfers: () => ({ queue: {} }),
}));
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [] }),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendDurableInfo: vi.fn() }));
vi.mock("@/services/fileBookmarksApi", () => ({
  listFileBookmarks: vi.fn(async () => []),
  addFileBookmark: vi.fn(),
  renameFileBookmark: vi.fn(),
  removeFileBookmark: vi.fn(),
  onFileBookmarksRekeyed: vi.fn(() => Promise.resolve(() => {})),
}));

import { TooltipProvider } from "@/components/ui";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { useAppStore } from "@/store/appStore";
import { useRemoteDesktopBrowseStore } from "@/store/remoteDesktopBrowseStore";
import { useRemoteDesktopFileRouteStore } from "@/store/remoteDesktopFileRouteStore";
import type { RemoteDesktopFilesStatus } from "@/hooks/useRemoteDesktopFiles";
import type { TabContent, TransferViewMeta } from "@/types/terminal";
import { TransferView } from "./TransferView";

setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 600,
});

let container: HTMLDivElement;
let root: Root;

function entry(path: string): FileEntry {
  return {
    name: path.split("/").pop()!,
    path,
    isDirectory: false,
    size: 10,
    modified: "",
    permissions: null,
    writable: null,
  };
}

function sshTab(id: string, partial: Partial<TabContent> = {}): TabContent {
  return {
    id,
    sessionId: `s-${id}`,
    title: "web-01",
    connectionType: "ssh",
    contentType: "terminal",
    connectionId: "conn-web",
    config: { type: "ssh", config: { host: "web-01.example", username: "deploy" } },
    ...partial,
  } as TabContent;
}

const desktopTab = {
  id: "tab-vnc",
  sessionId: "g-vnc",
  title: "desk.example",
  connectionType: "vnc",
  contentType: "remote-desktop",
  config: { type: "vnc", config: { host: "desk.example" } },
} as TabContent;

const READY_ROUTE = {
  status: "ready" as const,
  channel: { kind: "ssh" as const, host: "desk.example", user: "arne", sameHost: true },
  agentId: null,
  defaultDir: "/home/arne/Desktop",
};

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render(meta: TransferViewMeta) {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <TransferView meta={meta} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flush();
}

function openPicker(): HTMLElement[] {
  const trigger = document.querySelector(
    '[data-testid="transfer-view-remote-picker"]'
  ) as HTMLButtonElement;
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

function setTabs(...tabs: TabContent[]) {
  useAppStore.setState({
    tabContent: Object.fromEntries(tabs.map((t) => [t.id, t])),
    connectionTypes: [
      { typeId: "ssh", capabilities: { fileBrowser: true } },
      { typeId: "vnc", capabilities: { fileBrowser: false } },
    ] as unknown as ReturnType<typeof useAppStore.getState>["connectionTypes"],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.getHomeDir.mockResolvedValue("/home/me");
  api.localListDir.mockResolvedValue([]);
  api.sessionListFiles.mockImplementation(async (_s: string, p: string) => [entry(`${p}/a.txt`)]);
  api.sessionSupportsTransferQueue.mockResolvedValue(true);
  api.remoteDesktopOpenFileBrowser.mockResolvedValue({
    channel: READY_ROUTE.channel,
    startDir: READY_ROUTE.defaultDir,
  });
  useRemoteDesktopBrowseStore.setState({ sources: {} });
  publishRoute(READY_ROUTE);
});

/** The route the desktop tab publishes for its session (#9288). */
function publishRoute(files: RemoteDesktopFilesStatus, sessionId = "g-vnc") {
  useRemoteDesktopFileRouteStore.setState({ routes: { "tab-vnc": { sessionId, files } } });
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("TransferView remote picker (#9290)", () => {
  it("lists twin tabs by their tab-strip titles, each with its icon and host", async () => {
    setTabs(sshTab("a"), sshTab("b"));
    await render({ remoteTabId: null });

    const options = openPicker();
    expect(
      options.map((o) => o.querySelector(".ui-select__item-body > span")?.textContent)
    ).toEqual(["web-01", "web-01 (2)"]);
    for (const o of options) {
      expect(o.querySelector(".transfer-view__remote-option svg[data-icon]")).not.toBeNull();
      expect(o.querySelector(".ui-select__item-desc")?.textContent).toBe(
        "deploy@web-01.example (SFTP)"
      );
    }
  });

  it("lists a remote desktop with a ready file route by its route", async () => {
    setTabs(sshTab("a"), desktopTab);
    await render({ remoteTabId: null });

    const desk = openPicker().find((o) => o.dataset.value === "tab-vnc");
    expect(desk?.textContent).toContain("desk.example · SFTP");
    expect(desk?.querySelector(".ui-select__item-desc")?.textContent).toBe("arne@desk.example");
  });

  it("leaves out a remote desktop whose file route is not ready", async () => {
    publishRoute({ status: "unavailable", reason: "viewOnly" });
    setTabs(sshTab("a"), desktopTab);
    await render({ remoteTabId: null });

    expect(openPicker().map((o) => o.dataset.value)).toEqual(["a"]);
  });

  it("leaves out a ready route published for a session the tab no longer holds", async () => {
    publishRoute(READY_ROUTE, "g-old");
    setTabs(sshTab("a"), desktopTab);
    await render({ remoteTabId: null });

    expect(openPicker().map((o) => o.dataset.value)).toEqual(["a"]);
  });

  it("pairs with a remote desktop by opening its side channel before listing it", async () => {
    setTabs(desktopTab);
    await render({ remoteTabId: "tab-vnc" });

    expect(api.remoteDesktopOpenFileBrowser).toHaveBeenCalledWith("g-vnc", undefined);
    const openOrder = api.remoteDesktopOpenFileBrowser.mock.invocationCallOrder[0];
    const listOrder = api.sessionListFiles.mock.invocationCallOrder[0];
    expect(openOrder).toBeLessThan(listOrder);
    expect(api.sessionListFiles).toHaveBeenCalledWith("g-vnc", "/home/arne/Desktop");
    // The same registration Browse remote files makes, so the sidebar agrees.
    expect(useRemoteDesktopBrowseStore.getState().sources["tab-vnc"]?.sessionId).toBe("g-vnc");
  });
});
