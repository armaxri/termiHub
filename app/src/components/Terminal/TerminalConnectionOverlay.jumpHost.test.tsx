/**
 * A connect that fails at a jump host on the terminal connection overlay
 * (#8925): the heading names the hop in the editor Test's words (#8889) and
 * Edit connection opens the editor on that hop's field, not the target's. A
 * failure at the target keeps the target's heading and field.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { useAppStore } from "@/store/appStore";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";
import type { JumpHostConfig, SavedConnection } from "@/types/connection";
import type { JumpHostFailure } from "@/types/generated/JumpHostFailure";
import type { ConnectionErrorKind } from "@/utils/connectionErrorHints";

const TAB_ID = "tab-hop";
const PANEL_ID = "panel-hop";
const REFUSED = "Jump host hop 1 (bastion:22): Connection refused";

let container: HTMLDivElement;
let root: Root;
const openConnectionEditorTab = vi.fn();
const openNetworkDiagnosticTab = vi.fn();

function savedSsh(id: string, proxyJump: JumpHostConfig[]): SavedConnection {
  return {
    id,
    name: "app",
    config: { type: "ssh", config: { host: "app.internal", port: 22, proxyJump } },
    folderId: null,
  } as unknown as SavedConnection;
}

const inlineHop = (host: string): JumpHostConfig =>
  ({ host, port: 22, username: "ops", authMethod: "password" }) as JumpHostConfig;

function renderFailure(
  kind: ConnectionErrorKind,
  error: string,
  jumpHost?: JumpHostFailure,
  props: { connectionId?: string; jumpHosts?: JumpHostConfig[] } = {}
) {
  useAppStore.setState({
    terminalSpawnErrors: { [TAB_ID]: error },
    terminalSpawnErrorKinds: { [TAB_ID]: kind },
    terminalJumpHostFailures: jumpHost ? { [TAB_ID]: jumpHost } : {},
  });
  act(() => {
    root.render(
      <TerminalConnectionOverlay
        tabId={TAB_ID}
        panelId={PANEL_ID}
        tabTitle="app"
        isVisible={true}
        sessionType="ssh"
        target="app.internal"
        {...props}
      />
    );
  });
}

function query(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function heading(): string {
  return document.querySelector(".ui-content-overlay__heading")?.textContent ?? "";
}

function clickEdit(): { field: string; alternates?: string[] } {
  act(() => query("terminal-connection-edit-btn")!.click());
  expect(openConnectionEditorTab).toHaveBeenCalledTimes(1);
  return openConnectionEditorTab.mock.calls[0][2] as { field: string; alternates?: string[] };
}

const refusedAtBastion: JumpHostFailure = {
  hop: 0,
  host: "bastion",
  port: 22,
  authRejected: false,
};

describe("TerminalConnectionOverlay — jump-host failures (#8925)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    setConnectionsViewForTest({ folders: [], connections: [] });
    useAppStore.setState({
      terminalSpawnErrors: {},
      terminalSpawnErrorKinds: {},
      terminalJumpHostFailures: {},
      terminalAutoRetryCount: {},
      terminalWaitingForAgent: {},
      terminalRetryCounters: {},
      terminalReattaching: {},
      openConnectionEditorTab,
      openNetworkDiagnosticTab,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setConnectionsViewForTest({ folders: [], connections: [] });
  });

  it("names the jump host that refused the connection", () => {
    setConnectionsViewForTest({
      folders: [],
      connections: [savedSsh("conn-1", [inlineHop("bastion")])],
    });
    renderFailure("refused", REFUSED, refusedAtBastion, { connectionId: "conn-1" });
    expect(heading()).toBe("Jump host bastion:22 refused the connection");
  });

  it("opens the editor on the refused hop's port", () => {
    setConnectionsViewForTest({
      folders: [],
      connections: [savedSsh("conn-1", [inlineHop("bastion")])],
    });
    renderFailure("refused", REFUSED, refusedAtBastion, { connectionId: "conn-1" });
    expect(clickEdit()).toEqual(expect.objectContaining({ field: "jump-host-port-0" }));
  });

  it("names a hop of a chain by its place and focuses its field", () => {
    setConnectionsViewForTest({
      folders: [],
      connections: [savedSsh("conn-1", [inlineHop("edge"), inlineHop("inner")])],
    });
    renderFailure(
      "other",
      "Jump host hop 2 (inner:22): Authentication failed",
      { hop: 1, host: "inner", port: 22, authRejected: true },
      { connectionId: "conn-1" }
    );
    expect(heading()).toBe("Hop 2 inner:22 rejected the sign-in");
    expect(clickEdit()).toEqual(expect.objectContaining({ field: "jump-host-username-1" }));
  });

  it("opens a saved hop's connection picker", () => {
    setConnectionsViewForTest({
      folders: [],
      connections: [savedSsh("conn-1", [{ connectionId: "bastion-conn" } as JumpHostConfig])],
    });
    renderFailure("refused", REFUSED, refusedAtBastion, { connectionId: "conn-1" });
    expect(clickEdit()).toEqual(expect.objectContaining({ field: "jump-host-connection-0" }));
  });

  it("reads the tab's own chain without a saved connection", () => {
    renderFailure(
      "refused",
      "Jump host hop 1 (edge:22): Connection refused",
      { hop: 0, host: "edge", port: 22, authRejected: false },
      { jumpHosts: [inlineHop("edge"), inlineHop("inner")] }
    );
    expect(heading()).toBe("Hop 1 edge:22 refused the connection");
  });

  it("keeps the target's heading and field for a failure at the target", () => {
    setConnectionsViewForTest({
      folders: [],
      connections: [savedSsh("conn-1", [inlineHop("bastion")])],
    });
    renderFailure("refused", "app.internal:22: Connection refused", undefined, {
      connectionId: "conn-1",
    });
    expect(heading()).toBe("Connection refused");
    expect(clickEdit()).toEqual(expect.objectContaining({ field: "port" }));
  });

  it("keeps the jump host with its error and drops it on retry", () => {
    const store = useAppStore.getState();
    store.setTerminalSpawnError(TAB_ID, REFUSED, "refused", undefined, undefined, refusedAtBastion);
    expect(useAppStore.getState().terminalJumpHostFailures[TAB_ID]).toEqual(refusedAtBastion);
    // A later error at the target names no hop.
    store.setTerminalSpawnError(TAB_ID, "Connection refused", "refused");
    expect(useAppStore.getState().terminalJumpHostFailures[TAB_ID]).toBeUndefined();
    store.setTerminalSpawnError(TAB_ID, REFUSED, "refused", undefined, undefined, refusedAtBastion);
    useAppStore.getState().retryTerminalSpawn(TAB_ID);
    expect(useAppStore.getState().terminalJumpHostFailures[TAB_ID]).toBeUndefined();
  });
});
