/**
 * A terminal-less connection (`Capabilities.terminal === false`, e.g. FTP)
 * has its files in the File browser, so connecting one reveals it beside the
 * new tab (#9597), without toggling an already-open browser shut. A terminal
 * connection leaves the sidebar alone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/services/api", () => ({
  createTerminal: vi.fn(() => Promise.resolve("session-1")),
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveFieldSecrets: vi.fn(() => Promise.resolve({})),
  storeFieldSecrets: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendError: vi.fn() }));

import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import type { SavedConnection } from "@/types/connection";
import type { ConnectionTypeInfo } from "@/types/generated/ConnectionTypeInfo";
import { connectSavedConnection } from "./connectSavedConnection";
import { __trustAllSavedConnectionsForTest } from "@/services/savedConnectionTrust";
import { resolveCredential } from "@/services/api";

// The connect flow under test, not the check of changed connections (#6065).
__trustAllSavedConnectionsForTest(true);

const type = (typeId: string, capabilities: Record<string, boolean>) =>
  ({
    typeId,
    displayName: typeId.toUpperCase(),
    icon: "folder",
    capabilities,
    schema: { groups: [] },
  }) as unknown as ConnectionTypeInfo;

const FTP_TYPE = type("ftp", { terminal: false, fileBrowser: true });
const SERIAL_TYPE = type("serial", { terminal: true });

const FTP: SavedConnection = {
  id: "Files",
  name: "Files",
  folderId: null,
  config: { type: "ftp", config: { host: "ftp.example.com" } },
};

const SERIAL: SavedConnection = {
  id: "Board",
  name: "Board",
  folderId: null,
  config: { type: "serial", config: { port: "/dev/ttyUSB0" } },
};

let addTabSpy: ReturnType<typeof vi.fn>;

function setup(sidebar: { sidebarView: "connections" | "files"; sidebarCollapsed: boolean }) {
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    addTab: addTabSpy as unknown as ReturnType<typeof useAppStore.getState>["addTab"],
    credentialStoreStatus: { mode: "none", status: "unavailable" },
    connectionTypes: [FTP_TYPE, SERIAL_TYPE],
    ...sidebar,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  addTabSpy = vi.fn(() => "tab-new");
  vi.spyOn(toast, "loading").mockReturnValue("toast");
  vi.spyOn(toast, "dismiss").mockImplementation(() => {});
  vi.spyOn(toast, "info").mockImplementation(() => "toast");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("connectSavedConnection — terminal-less tab reveals the File browser (#9597)", () => {
  it("connecting an FTP connection from Connections switches the sidebar to Files", async () => {
    setup({ sidebarView: "connections", sidebarCollapsed: false });
    const result = await connectSavedConnection(FTP);
    expect(result.status).toBe("opened");
    expect(addTabSpy.mock.calls[0][3]).toMatchObject({ contentType: "file-browser" });
    const state = useAppStore.getState();
    expect(state.sidebarView).toBe("files");
    expect(state.sidebarCollapsed).toBe(false);
  });

  it("expands a collapsed sidebar onto Files", async () => {
    setup({ sidebarView: "connections", sidebarCollapsed: true });
    await connectSavedConnection(FTP);
    const state = useAppStore.getState();
    expect(state.sidebarView).toBe("files");
    expect(state.sidebarCollapsed).toBe(false);
  });

  it("leaves an already-open File browser open", async () => {
    setup({ sidebarView: "files", sidebarCollapsed: false });
    await connectSavedConnection(FTP);
    const state = useAppStore.getState();
    expect(state.sidebarView).toBe("files");
    expect(state.sidebarCollapsed).toBe(false);
  });

  it("a terminal connection leaves the sidebar on Connections", async () => {
    setup({ sidebarView: "connections", sidebarCollapsed: false });
    const result = await connectSavedConnection(SERIAL);
    expect(result.status).toBe("opened");
    expect(useAppStore.getState().sidebarView).toBe("connections");
  });
});

describe("connectSavedConnection — FTP Save credentials (#10054)", () => {
  const SAVED_FTP: SavedConnection = {
    ...FTP,
    config: {
      type: "ftp",
      config: { host: "ftp.example.com", username: "u", savePassword: true },
    },
  };

  it("connects with the stored password, without asking", async () => {
    setup({ sidebarView: "files", sidebarCollapsed: false });
    vi.mocked(resolveCredential).mockResolvedValueOnce("stored-pw");
    const requestPassword = vi.fn();
    useAppStore.setState({
      requestPassword: requestPassword as unknown as ReturnType<
        typeof useAppStore.getState
      >["requestPassword"],
    });

    const result = await connectSavedConnection(SAVED_FTP);

    expect(result.status).toBe("opened");
    expect(resolveCredential).toHaveBeenCalledWith("Files", "password", null);
    expect(requestPassword).not.toHaveBeenCalled();
    expect(addTabSpy.mock.calls[0][2]).toMatchObject({
      type: "ftp",
      config: { host: "ftp.example.com", password: "stored-pw" },
    });
  });

  it("reads nothing for an anonymous login", async () => {
    setup({ sidebarView: "files", sidebarCollapsed: false });
    const anonymous: SavedConnection = {
      ...SAVED_FTP,
      config: {
        type: "ftp",
        config: { host: "ftp.example.com", anonymous: true, savePassword: true },
      },
    };

    const result = await connectSavedConnection(anonymous);

    expect(result.status).toBe("opened");
    expect(resolveCredential).not.toHaveBeenCalled();
  });

  it("reads nothing while Save credentials is off", async () => {
    setup({ sidebarView: "files", sidebarCollapsed: false });

    await connectSavedConnection(FTP);

    expect(resolveCredential).not.toHaveBeenCalled();
  });
});
