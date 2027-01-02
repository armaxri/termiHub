/**
 * A tunnel without a typed name is named after what it reaches (#10150), as a
 * connection is (#6646): the suggestion shows as the Name placeholder, stays
 * current as the fields change, is saved while Name is blank, and is unique.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([{ name: "en0", addr: "192.168.1.20" }])),
}));

import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion, setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import { byTestId, typeInto } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { seedLayoutState } from "@/test/layoutState";
import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import type { TunnelEditorMeta } from "@/types/terminal";
import type { TunnelConfig } from "@/types/tunnel";
import { TunnelEditor } from "./TunnelEditor";

const TAB = "tab-1";
const ssh = (id: string, name: string) => ({
  id,
  name,
  folderId: null,
  config: { type: "ssh", config: { host: `${id}.example`, username: "u" } },
});

let container: HTMLDivElement;
let root: Root;
const actions = {
  saveTunnel: vi.fn(async (_tunnel: TunnelConfig) => {}),
  startTunnel: vi.fn(async (_id: string) => {}),
  reconnectTunnel: vi.fn(async (_id: string) => {}),
  closeTab: vi.fn(),
  openConnectionEditorTab: vi.fn(),
};

async function render(meta: Partial<TunnelEditorMeta> = {}) {
  await act(async () =>
    root.render(
      withTooltip(<TunnelEditor tabId={TAB} meta={{ tunnelId: null, ...meta }} isVisible={true} />)
    )
  );
  await flushAsync();
}
const field = (name: string) => byTestId(`tunnel-editor-${name}`) as HTMLInputElement;
const nameField = () => field("name");
const note = () => byTestId("tunnel-editor-note")?.textContent ?? "";
const saved = () => actions.saveTunnel.mock.calls[0][0];
const press = async (name: string) => {
  await act(async () => field(name).click());
  await flushAsync();
};

function pickServer(label: string) {
  const trigger = field("ssh-connection");
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (o) => o.textContent === label
  );
  expect(option).toBeTruthy();
  act(() => {
    option!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

setupAgentsRegion();
setupConnectionsRegion();

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ ...useAppStore.getInitialState(), ...actions });
  seedAgentsRegion({ remoteAgents: [] });
  seedConnectionsRegion({
    connections: [ssh("ssh-1", "Build Box"), ssh("ssh-2", "Edge")] as never,
  });
  seedLayoutState({
    rootPanel: { type: "leaf", id: "p", tabs: [{ id: TAB }], activeTabId: TAB } as never,
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState(useAppStore.getInitialState());
});

describe("a new tunnel's name (#10150)", () => {
  it("of a dynamic tunnel with every field filled is suggested, and Save goes through", async () => {
    await render({ tunnelType: "dynamic" });
    expect(nameField().value).toBe("");
    expect(nameField().placeholder).toBe("Browse through Build Box");
    expect(container.textContent).toContain("Named after the target until you type a name.");
    expect(note()).not.toContain("a name");
    expect(field("save").getAttribute("aria-disabled")).toBe("false");
    await press("save");
    expect(saved().name).toBe("Browse through Build Box");
  });

  it("of a remote tunnel is suggested from the start", async () => {
    await render({ tunnelType: "remote" });
    expect(nameField().placeholder).toMatch(/^Port \d+ for Build Box$/);
    expect(note()).not.toContain("a name");
  });

  it("follows the fields while no name is typed", async () => {
    await render({ tunnelType: "dynamic" });
    pickServer("Edge");
    expect(nameField().placeholder).toBe("Browse through Edge");
    await press("save");
    expect(saved().name).toBe("Browse through Edge");
  });

  it("of a local tunnel follows the target host", async () => {
    await render({ tunnelType: "local" });
    expect(note()).toContain("a name");
    typeInto("tunnel-editor-remote-host", "db.internal");
    expect(nameField().placeholder).toBe("db.internal");
    typeInto("tunnel-editor-remote-host", "cache.internal");
    expect(nameField().placeholder).toBe("cache.internal");
    expect(nameField().value).toBe("");
  });

  it("typed is never replaced, and clearing it brings the suggestion back", async () => {
    await render({ tunnelType: "dynamic" });
    typeInto("tunnel-editor-name", "SOCKS");
    expect(container.textContent).not.toContain("Named after the target");
    pickServer("Edge");
    expect(nameField().value).toBe("SOCKS");
    typeInto("tunnel-editor-name", "");
    expect(nameField().placeholder).toBe("Browse through Edge");
    typeInto("tunnel-editor-name", "SOCKS");
    await press("save");
    expect(saved().name).toBe("SOCKS");
  });

  it("is made unique against the other services", async () => {
    const other: TunnelConfig = {
      id: "t-1",
      name: "Browse through Build Box",
      sshConnectionId: "ssh-1",
      tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
      autoStart: false,
      reconnectOnDisconnect: false,
    };
    const server: EmbeddedServerConfig = {
      id: "srv-1",
      name: "browse through build box 2",
      serverType: "http",
      rootDirectory: "/srv",
      bindHost: "127.0.0.1",
      port: 8080,
      autoStart: false,
      readOnly: true,
      directoryListing: true,
    };
    act(() => useAppStore.setState({ tunnels: [other], embeddedServers: [server] }));
    await render({ tunnelType: "dynamic" });
    expect(nameField().placeholder).toBe("Browse through Build Box 3");
    await press("save");
    expect(saved().name).toBe("Browse through Build Box 3");
  });

  it("of a saved tunnel is not counted against itself", async () => {
    const own: TunnelConfig = {
      id: "t-1",
      name: "",
      sshConnectionId: "ssh-1",
      tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
      autoStart: false,
      reconnectOnDisconnect: false,
    };
    act(() => useAppStore.setState({ tunnels: [{ ...own, name: "Browse through Build Box" }] }));
    await render({ tunnelId: "t-1" });
    typeInto("tunnel-editor-name", "");
    expect(nameField().placeholder).toBe("Browse through Build Box");
  });
});
