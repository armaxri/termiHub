/**
 * A restored transfer view pairs its remote pane again by its saved
 * connection (#7071): it waits for a connected session of that connection,
 * offers the guarded Connect meanwhile, and records a chosen remote so the
 * pairing is saved by reference.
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

const prod: SavedConnection = {
  id: "ssh-1",
  name: "Prod",
  folderId: null,
  config: { type: "ssh", config: { host: "prod" } },
};

const view: TabContent = {
  id: "tv",
  sessionId: null,
  title: "Transfer: Prod",
  connectionType: "local",
  contentType: "transfer-view",
  config: { type: "local", config: {} },
  transferViewMeta: { remoteTabId: null, remoteConnectionId: "ssh-1" },
};

/** A file browser of Prod: it holds a session once it is connected. */
function browser(id: string, sessionId: string | null, connectionId = "ssh-1"): TabContent {
  return {
    id,
    sessionId,
    title: id,
    connectionType: "ssh",
    contentType: "file-browser",
    config: prod.config,
    connectionId,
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

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.getHomeDir.mockResolvedValue("/home/me");
  api.localListDir.mockResolvedValue([]);
  api.sessionListFiles.mockResolvedValue([]);
  api.sessionSupportsTransferQueue.mockResolvedValue(false);
  seedConnectionsRegion({ connections: [prod] });
  useAppStore.setState({
    tabContent: { tv: view },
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

describe("TransferView restored pairing (#7071)", () => {
  it("waits for its connection without connecting it", async () => {
    await render();
    expect(q("transfer-view-waiting-remote")?.textContent).toBe("Waiting for Prod to connect.");
    expect(connectSavedConnection).not.toHaveBeenCalled();
    expect(api.sessionListFiles).not.toHaveBeenCalled();
  });

  it("connects through the guarded connect when asked", async () => {
    await render();
    await act(async () => {
      (q("transfer-view-connect-remote") as HTMLButtonElement).click();
    });
    expect(connectSavedConnection).toHaveBeenCalledWith(prod);
  });

  it("pairs with a connected session of its connection, not another one", async () => {
    await render();
    await setTabs([view, browser("other", "s-0", "ssh-2"), browser("fb", null)]);
    expect(meta()?.remoteTabId).toBeNull();
    await setTabs([view, browser("other", "s-0", "ssh-2"), browser("fb", "s-9")]);
    expect(meta()).toEqual({ remoteTabId: "fb", remoteConnectionId: "ssh-1" });
    expect(api.sessionListFiles).toHaveBeenCalledWith("s-9", "~");
    expect(q("transfer-view-waiting-remote")).toBeNull();
  });

  it("asks to choose a remote as before when it waits for nothing", async () => {
    useAppStore.setState({
      tabContent: { tv: { ...view, transferViewMeta: { remoteTabId: null } } },
    });
    await render();
    expect(q("transfer-view-no-remote")).not.toBeNull();
    expect(q("transfer-view-connect-remote")).toBeNull();
  });
});

describe("TransferView with no remote open (#7328)", () => {
  const unpaired = { ...view, transferViewMeta: { remoteTabId: null } };
  const shell: SavedConnection = {
    id: "local-1",
    name: "Shell",
    folderId: null,
    config: { type: "local", config: {} },
  };

  beforeEach(() => {
    useAppStore.setState({ tabContent: { tv: unpaired } });
  });

  it("offers the saved connections it can browse, not this computer's shells", async () => {
    seedConnectionsRegion({ connections: [shell, prod] });
    await render();
    expect(q("transfer-view-no-remote")?.textContent).toBe(
      "Connect a saved connection to browse it here."
    );
    const connect = q("transfer-view-connect-ssh-1") as HTMLButtonElement;
    expect(connect.textContent).toContain("Prod");
    expect(connect.getAttribute("aria-label")).toBe("Connect and browse Prod");
    expect(q("transfer-view-connect-local-1")).toBeNull();
  });

  it("connects the chosen connection through the guarded connect", async () => {
    await render();
    await act(async () => {
      (q("transfer-view-connect-ssh-1") as HTMLButtonElement).click();
    });
    expect(connectSavedConnection).toHaveBeenCalledWith(prod);
  });

  it("waits for the connection it opened and pairs with it once it is up", async () => {
    vi.mocked(connectSavedConnection).mockResolvedValueOnce({
      status: "opened",
      tabId: "fb",
    } as Awaited<ReturnType<typeof connectSavedConnection>>);
    await render();
    await act(async () => {
      (q("transfer-view-connect-ssh-1") as HTMLButtonElement).click();
    });
    await setTabs([unpaired, browser("fb", null)]);
    expect(q("transfer-view-waiting-remote")?.textContent).toBe("Waiting for Prod to connect.");
    await setTabs([unpaired, browser("fb", "s-9")]);
    expect(meta()).toEqual({ remoteTabId: "fb", remoteConnectionId: "ssh-1" });
    expect(api.sessionListFiles).toHaveBeenCalledWith("s-9", "~");
  });

  it("keeps offering the connections when the connect opened nothing", async () => {
    // The mocked connect resolves without an opened tab: the user backed out.
    await render();
    await act(async () => {
      (q("transfer-view-connect-ssh-1") as HTMLButtonElement).click();
    });
    await flush();
    expect(q("transfer-view-waiting-remote")).toBeNull();
    expect(q("transfer-view-connect-ssh-1")).not.toBeNull();
  });

  it("says what to open when no saved connection browses files", async () => {
    seedConnectionsRegion({ connections: [shell] });
    await render();
    expect(q("transfer-view-no-remote")?.textContent).toBe(
      "Open an SSH, SFTP, FTP, Docker or agent connection to browse it here."
    );
    expect(q("transfer-view-connect-list")).toBeNull();
  });

  it("offers a new connection when nothing is open or saved to browse (#7547)", async () => {
    seedConnectionsRegion({ connections: [shell] });
    const original = useAppStore.getState().openConnectionEditorTab;
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab });
    await render();
    const button = q("transfer-view-new-connection") as HTMLButtonElement;
    expect(button.textContent).toBe("New connection…");
    await act(async () => button.click());
    useAppStore.setState({ openConnectionEditorTab: original });
    expect(openConnectionEditorTab).toHaveBeenCalledWith("new");
    // Off, the arrows say why in their names (#7547).
    expect(q("transfer-view-copy-to-remote")?.getAttribute("aria-label")).toBe(
      "Copy selected local items to the remote folder: Open a remote connection first"
    );
  });

  it("offers no new connection while saved connections can be connected", async () => {
    await render();
    expect(q("transfer-view-connect-list")).not.toBeNull();
    expect(q("transfer-view-new-connection")).toBeNull();
  });
});

describe("setTransferViewRemote (#7071)", () => {
  it("records the chosen tab and its saved connection, and drops it for an unsaved one", () => {
    useAppStore.setState({
      tabContent: { tv: view, fb: browser("fb", "s-9"), adhoc: browser("adhoc", "s-2", "") },
    });
    useAppStore.getState().setTransferViewRemote("tv", "fb");
    expect(meta()).toEqual({ remoteTabId: "fb", remoteConnectionId: "ssh-1" });
    useAppStore.getState().setTransferViewRemote("tv", "adhoc");
    expect(meta()).toEqual({ remoteTabId: "adhoc" });
    useAppStore.getState().setTransferViewRemote("tv", null);
    expect(meta()).toEqual({ remoteTabId: null });
  });
});
