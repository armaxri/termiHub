/**
 * The files entry points of a saved connection (#7099): which connections
 * offer Browse files and Open transfer view, and what each one does.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import type { ConnectionTypeInfo } from "@/services/api";
import type { SavedConnection } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import {
  agentDefinitionFileActions,
  browseFilesOf,
  connectionFileActions,
  fileCapableConnections,
  openTransferViewOf,
  showTransfers,
} from "./connectionFileActions";

const { info, transfersView } = vi.hoisted(() => ({
  info: vi.fn(),
  transfersView: vi.fn(() => ({ queue: {} as Record<string, unknown>, minimized: true })),
}));
vi.mock("@/components/ui", () => ({ toast: { info } }));
vi.mock("@/store/transfersBridge", () => ({ currentTransfersView: transfersView }));

function type(typeId: string, fileBrowser: boolean): ConnectionTypeInfo {
  return {
    typeId,
    displayName: typeId,
    capabilities: { monitoring: false, fileBrowser, resize: true, persistent: false },
  } as unknown as ConnectionTypeInfo;
}

const TYPES = [type("ssh", true), type("ftp", true), type("local", true), type("serial", false)];

function conn(id: string, typeId: string, settings: Record<string, unknown> = {}): SavedConnection {
  return { id, name: id, folderId: null, config: { type: typeId, config: settings } };
}

function tab(id: string): TerminalTab {
  return { id, panelId: "p1" } as unknown as TerminalTab;
}

describe("connectionFileActions", () => {
  it("offers both on a remote type that browses files", () => {
    expect(connectionFileActions("ssh", conn("a", "ssh").config, TYPES, true)).toEqual({
      browse: true,
      transfer: true,
    });
    expect(connectionFileActions("ftp", conn("a", "ftp").config, TYPES, true).transfer).toBe(true);
  });

  it("offers only Browse files on a local shell, which browses this computer", () => {
    expect(connectionFileActions("local", conn("a", "local").config, TYPES, true)).toEqual({
      browse: true,
      transfer: false,
    });
  });

  it("offers nothing on a type without a file system", () => {
    expect(connectionFileActions("serial", conn("a", "serial").config, TYPES, true)).toEqual({
      browse: false,
      transfer: false,
    });
    expect(connectionFileActions("unknown", undefined, TYPES, true).browse).toBe(false);
  });

  it("offers nothing when browsing is off for the connection or everywhere", () => {
    const off = conn("a", "ssh", { enableFileBrowser: false }).config;
    expect(connectionFileActions("ssh", off, TYPES, true).browse).toBe(false);
    expect(connectionFileActions("ssh", conn("a", "ssh").config, TYPES, false).browse).toBe(false);
    const on = conn("a", "ssh", { enableFileBrowser: true }).config;
    expect(connectionFileActions("ssh", on, TYPES, false).browse).toBe(true);
  });
});

describe("agentDefinitionFileActions", () => {
  it("follows the agent's own registry", () => {
    expect(agentDefinitionFileActions("ssh", [type("ssh", true)], true)).toEqual({
      browse: true,
      transfer: true,
    });
    expect(agentDefinitionFileActions("serial", [type("serial", false)], true).browse).toBe(false);
    expect(agentDefinitionFileActions("ssh", [], true).browse).toBe(false);
  });

  it("offers nothing on a tunnelled remote desktop or with browsing off", () => {
    expect(agentDefinitionFileActions("vnc", [type("vnc", true)], true).browse).toBe(false);
    expect(agentDefinitionFileActions("ssh", [type("ssh", true)], false).browse).toBe(false);
  });

  it("offers nothing while the agent turned its file browser off (#9472)", () => {
    const off = { agentSettings: { enableFileBrowser: false } };
    expect(agentDefinitionFileActions("ssh", [type("ssh", true)], true, off)).toEqual({
      browse: false,
      transfer: false,
    });
    const on = { agentSettings: { enableFileBrowser: true } };
    expect(agentDefinitionFileActions("ssh", [type("ssh", true)], true, on).browse).toBe(true);
  });
});

describe("fileCapableConnections", () => {
  it("keeps the connections that browse files, in order", () => {
    const list = [conn("s", "serial"), conn("b", "ssh"), conn("a", "ftp")];
    expect(fileCapableConnections(list, TYPES, true).map((c) => c.id)).toEqual(["b", "a"]);
  });
});

describe("browseFilesOf / openTransferViewOf", () => {
  const setSidebarView = vi.fn();
  const setActiveTab = vi.fn();
  const openTransferViewTab = vi.fn();
  const setTransferQueueMinimized = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      setSidebarView,
      setActiveTab,
      openTransferViewTab,
      setTransferQueueMinimized,
    });
  });

  it("shows the File browser on an open tab without connecting again", () => {
    const open = vi.fn();
    browseFilesOf(tab("t1"), open);
    expect(setSidebarView).toHaveBeenCalledWith("files");
    expect(setActiveTab).toHaveBeenCalledWith("t1", "p1");
    expect(open).not.toHaveBeenCalled();
  });

  // #9606: Browse files toggled the view, so an open File browser collapsed.
  it("leaves a File browser that already shows open", () => {
    const realSetSidebarView = useAppStore.getInitialState().setSidebarView;
    useAppStore.setState({
      setSidebarView: realSetSidebarView,
      sidebarView: "files",
      sidebarCollapsed: false,
      sidebarNarrow: false,
    });
    browseFilesOf(tab("t1"), vi.fn());
    expect(useAppStore.getState().sidebarView).toBe("files");
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  });

  it("opens a collapsed sidebar on the File browser", () => {
    useAppStore.setState({ sidebarView: "files", sidebarCollapsed: true, sidebarNarrow: false });
    browseFilesOf(tab("t1"), vi.fn());
    expect(setSidebarView).toHaveBeenCalledWith("files");
  });

  it("connects first when the connection has no open tab", () => {
    const open = vi.fn();
    browseFilesOf(null, open);
    expect(setSidebarView).toHaveBeenCalledWith("files");
    expect(open).toHaveBeenCalledTimes(1);
    expect(setActiveTab).not.toHaveBeenCalled();
  });

  it("pairs an open tab in the transfer view", () => {
    const open = vi.fn();
    openTransferViewOf(tab("t1"), open);
    expect(openTransferViewTab).toHaveBeenCalledWith({ remoteTabId: "t1" });
    expect(open).not.toHaveBeenCalled();
  });

  it("pairs the tab a connect opens, and nothing when it opens none", () => {
    let then: ((tabId: string) => void) | undefined;
    openTransferViewOf(null, (cb) => (then = cb));
    expect(openTransferViewTab).not.toHaveBeenCalled();
    then?.("t9");
    expect(openTransferViewTab).toHaveBeenCalledWith({ remoteTabId: "t9" });
  });

  it("Show transfers opens the panel, or says there are none", () => {
    showTransfers();
    expect(info).toHaveBeenCalledTimes(1);
    expect(setTransferQueueMinimized).not.toHaveBeenCalled();

    transfersView.mockReturnValueOnce({ queue: { x: {} }, minimized: true });
    showTransfers();
    expect(setTransferQueueMinimized).toHaveBeenCalledWith(false);
  });
});
