/**
 * The transfer view's remote picker lists saved connections too (#9744): an
 * Open group with the tabs it can pair with and a searchable Saved group with
 * the file-capable saved connections not open yet. Picking a saved one
 * connects it through the guarded connect and pairs the pane once it is up,
 * from an empty view or one already paired with another connection.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const api = vi.hoisted(() => ({
  getHomeDir: vi.fn(),
  localListDir: vi.fn(),
  sessionListFiles: vi.fn(),
  sessionSupportsTransferQueue: vi.fn(),
}));
vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return { ...actual, ...api };
});
vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  getSettings: vi.fn(() => Promise.resolve({ version: "1", externalConnectionFiles: [] })),
  saveSettings: vi.fn(() => Promise.resolve()),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/utils/connectSavedConnection", () => ({
  connectSavedConnection: vi.fn(() => Promise.resolve({})),
}));
vi.mock("@/store/useProjectedTransfers", () => ({
  useProjectedTransfers: () => ({ queue: {} }),
}));
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [] }),
}));
vi.mock("@/hooks/useTransferControls", () => ({
  useTransferControls: () => ({
    handlePause: vi.fn(),
    handleResume: vi.fn(),
    handleCancel: vi.fn(),
    handleRetry: vi.fn(),
  }),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/services/fileBookmarksApi", () => ({
  listFileBookmarks: vi.fn(() => Promise.resolve([])),
  addFileBookmark: vi.fn(),
  renameFileBookmark: vi.fn(),
  removeFileBookmark: vi.fn(),
  onFileBookmarksRekeyed: vi.fn(() => Promise.resolve(() => {})),
}));

import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import { connectSavedConnection } from "@/utils/connectSavedConnection";
import type { SavedConnection } from "@/types/connection";
import type { TabContent, TransferViewMeta } from "@/types/terminal";
import { TransferView } from "./TransferView";

setupConnectionsRegion();

function ssh(id: string, name: string, host: string): SavedConnection {
  return { id, name, folderId: null, config: { type: "ssh", config: { host } } };
}

const prod = ssh("ssh-1", "Prod", "prod.example");
const stage = ssh("ssh-2", "Stage", "stage.example");
const shell: SavedConnection = {
  id: "local-1",
  name: "Shell",
  folderId: null,
  config: { type: "local", config: {} },
};

/** A file browser of a saved connection: it holds a session once connected. */
function browser(id: string, sessionId: string | null, conn: SavedConnection): TabContent {
  return {
    id,
    sessionId,
    title: conn.name,
    connectionType: "ssh",
    contentType: "file-browser",
    config: conn.config,
    connectionId: conn.id,
  };
}

function viewTab(meta: TransferViewMeta): TabContent {
  return {
    id: "tv",
    sessionId: null,
    title: "Transfer",
    connectionType: "local",
    contentType: "transfer-view",
    config: { type: "local", config: {} },
    transferViewMeta: meta,
  };
}

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
const meta = (): TransferViewMeta | undefined =>
  useAppStore.getState().tabContent.tv?.transferViewMeta;

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <TransferView tabId="tv" meta={meta()!} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flush();
}

async function setTabs(tabs: TabContent[]) {
  await act(async () => {
    useAppStore.setState({ tabContent: Object.fromEntries(tabs.map((t) => [t.id, t])) });
  });
  await flush();
}

const picker = () => q("transfer-view-remote-picker") as HTMLInputElement;

function openPicker(): HTMLElement[] {
  act(() => (q("transfer-view-remote-picker-toggle") as HTMLButtonElement).click());
  return options();
}

function options(): HTMLElement[] {
  const list = q("transfer-view-remote-picker-listbox");
  return Array.from(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
}

function groups(): { label: string; values: string[] }[] {
  const list = q("transfer-view-remote-picker-listbox");
  return Array.from(list?.querySelectorAll<HTMLElement>('[role="group"]') ?? []).map((g) => ({
    label: document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent ?? "",
    values: Array.from(g.querySelectorAll<HTMLElement>('[role="option"]')).map(
      (o) => o.dataset.value ?? ""
    ),
  }));
}

function typeInto(el: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pick(value: string) {
  const option = options().find((o) => o.dataset.value === value);
  expect(option).toBeDefined();
  await act(async () => option!.click());
  await flush();
}

const opened = (tabId: string) =>
  vi.mocked(connectSavedConnection).mockResolvedValueOnce({
    status: "opened",
    tabId,
  } as Awaited<ReturnType<typeof connectSavedConnection>>);

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.getHomeDir.mockResolvedValue("/home/me");
  api.localListDir.mockResolvedValue([]);
  api.sessionListFiles.mockResolvedValue([]);
  api.sessionSupportsTransferQueue.mockResolvedValue(false);
  seedConnectionsRegion({ connections: [shell, prod, stage] });
  useAppStore.setState({
    tabContent: {
      tv: viewTab({ remoteTabId: "fb-prod", remoteConnectionId: "ssh-1" }),
      "fb-prod": browser("fb-prod", "s-1", prod),
    },
    connectionTypes: [
      { typeId: "ssh", capabilities: { fileBrowser: true } },
    ] as unknown as ReturnType<typeof useAppStore.getState>["connectionTypes"],
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("TransferView remote picker: saved connections (#9744)", () => {
  it("lists open tabs and the saved connections not open yet in two groups", async () => {
    await render();
    openPicker();
    expect(groups()).toEqual([
      { label: "Open", values: ["tab:fb-prod"] },
      { label: "Saved", values: ["saved:ssh-2"] },
    ]);
    const saved = options().find((o) => o.dataset.value === "saved:ssh-2")!;
    expect(saved.textContent).toContain("Stage");
    expect(saved.querySelector("svg[data-icon]")).not.toBeNull();
  });

  it("lists every saved connection it can browse, not only the few recent ones", async () => {
    const many = Array.from({ length: 6 }, (_, i) => ssh(`m-${i}`, `Host ${i}`, `h${i}.example`));
    seedConnectionsRegion({ connections: [prod, ...many] });
    await render();
    openPicker();
    expect(groups()[1]).toEqual({ label: "Saved", values: many.map((c) => `saved:${c.id}`) });
  });

  it("narrows the list to the connections matching the search", async () => {
    seedConnectionsRegion({ connections: [prod, stage, ssh("ssh-3", "Backup", "bk.example")] });
    await render();
    typeInto(picker(), "stage");
    expect(options().map((o) => o.dataset.value)).toEqual(["saved:ssh-2"]);
    typeInto(picker(), "bk.ex");
    expect(options().map((o) => o.dataset.value)).toEqual(["saved:ssh-3"]);
  });

  it("connects a second saved connection and pairs with it once it is up", async () => {
    opened("fb-stage");
    await render();
    openPicker();
    await pick("saved:ssh-2");
    expect(connectSavedConnection).toHaveBeenCalledWith(stage);
    expect(q("transfer-view-waiting-remote")?.textContent).toBe("Waiting for Stage to connect.");

    const view = useAppStore.getState().tabContent.tv;
    await setTabs([view, browser("fb-prod", "s-1", prod), browser("fb-stage", null, stage)]);
    expect(q("transfer-view-waiting-remote")).not.toBeNull();
    await setTabs([view, browser("fb-prod", "s-1", prod), browser("fb-stage", "s-2", stage)]);
    expect(meta()).toEqual({ remoteTabId: "fb-stage", remoteConnectionId: "ssh-2" });
    expect(api.sessionListFiles).toHaveBeenCalledWith("s-2", "~");
  });

  it("leaves the pairing unchanged when the connect prompt is cancelled", async () => {
    // The mocked connect resolves without an opened tab: the user backed out.
    await render();
    openPicker();
    await pick("saved:ssh-2");
    expect(connectSavedConnection).toHaveBeenCalledWith(stage);
    expect(meta()).toEqual({ remoteTabId: "fb-prod", remoteConnectionId: "ssh-1" });
    expect(q("transfer-view-waiting-remote")).toBeNull();
    expect(picker().value).toBe("Prod");
  });

  it("connects a saved connection from an empty view", async () => {
    useAppStore.setState({ tabContent: { tv: viewTab({ remoteTabId: null }) } });
    opened("fb-prod");
    await render();
    expect(picker().disabled).toBe(false);
    openPicker();
    expect(groups()).toEqual([{ label: "Saved", values: ["saved:ssh-1", "saved:ssh-2"] }]);
    await pick("saved:ssh-1");
    expect(connectSavedConnection).toHaveBeenCalledWith(prod);
    expect(q("transfer-view-waiting-remote")?.textContent).toBe("Waiting for Prod to connect.");
  });

  it("pairs with another open tab picked from the Open group", async () => {
    await setTabs([
      useAppStore.getState().tabContent.tv,
      browser("fb-prod", "s-1", prod),
      browser("fb-stage", "s-2", stage),
    ]);
    await render();
    openPicker();
    expect(groups()).toEqual([{ label: "Open", values: ["tab:fb-prod", "tab:fb-stage"] }]);
    await pick("tab:fb-stage");
    expect(meta()).toEqual({ remoteTabId: "fb-stage", remoteConnectionId: "ssh-2" });
    expect(connectSavedConnection).not.toHaveBeenCalled();
  });
});
