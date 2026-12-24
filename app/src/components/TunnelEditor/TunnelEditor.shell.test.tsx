/** The tunnel editor on the services' shell (#6028, slice 8). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([{ name: "en0", addr: "192.168.1.20" }])),
}));

import { listNetworkInterfaces } from "@/services/embeddedServerApi";
import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion, setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { checkA11y } from "@/test/axe";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import { byTestId, typeInto } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { seedLayoutState } from "@/test/layoutState";
import { leaveField } from "@/test/leaveField";
import { withTooltip } from "@/test/tooltip";
import type { TunnelEditorMeta } from "@/types/terminal";
import type { TunnelConfig, TunnelStatus } from "@/types/tunnel";
import { useEditorViews } from "@/components/ServiceEditor/editorView";
import { TunnelEditor } from "./TunnelEditor";

const TAB = "tab-1";
const DB: TunnelConfig = {
  id: "db",
  name: "Shop database",
  sshConnectionId: "ssh-1",
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 15432, remoteHost: "db", remotePort: 5432 },
  },
  autoStart: false,
  reconnectOnDisconnect: false,
};
const SERVER = {
  id: "ssh-1",
  name: "Build Box",
  folderId: null,
  config: { type: "ssh", config: { host: "build.example", username: "u" } },
};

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
function seed(tunnel: TunnelConfig, status: TunnelStatus = "disconnected") {
  const stats = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
  useAppStore.setState({
    tunnels: [tunnel],
    tunnelStates: { [tunnel.id]: { tunnelId: tunnel.id, status, stats } },
  });
}
const field = (name: string) => byTestId(`tunnel-editor-${name}`) as HTMLInputElement;
const press = async (name: string) => {
  await act(async () => field(name).click());
  await flushAsync();
};
const type = (name: string, value: string) => typeInto(`tunnel-editor-${name}`, value);
const text = (name: string) => field(name)?.textContent;
const saved = () => actions.saveTunnel.mock.calls[0][0].tunnelType.config;

setupAgentsRegion();
setupConnectionsRegion();

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ ...useAppStore.getInitialState(), ...actions });
  seedAgentsRegion({ remoteAgents: [{ id: "a1", name: "Edge box", config: {} } as never] });
  seedConnectionsRegion({ connections: [SERVER as never] });
  seedLayoutState({
    rootPanel: { type: "leaf", id: "p", tabs: [{ id: TAB }], activeTabId: TAB } as never,
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState(useAppStore.getInitialState());
});

describe("what one came for", () => {
  it("comes first: the target, then the server, the port and who", async () => {
    await render({ tunnelType: "local" });
    expect(text("title")).toBe("Reach something through a server");
    expect(text("type-selector")).toBeUndefined();
    const order = [
      "remote-host",
      "remote-port",
      "ssh-connection",
      "host",
      "local-port",
      "bind-here",
      "sentence",
      "name",
      "description",
      "auto-start",
      "show-path",
      "save-start",
    ].map(field);
    for (let i = 1; i < order.length; i += 1) {
      const follows = order[i - 1].compareDocumentPosition(order[i]);
      expect(follows & Node.DOCUMENT_POSITION_FOLLOWING, String(i)).toBeTruthy();
    }
    expect(byTestId("tunnel-diagram")).toBeNull();
    await press("show-path");
    expect(byTestId("tunnel-diagram")).not.toBeNull();
    expect(field("show-path").getAttribute("aria-expanded")).toBe("true");
  });

  it.each([
    ["local", "remote-host", "localhost"],
    ["remote", "local-host", "localhost"],
    ["dynamic", "local-port", "1080"],
  ] as const)("of a new %s tunnel has the focus, and is typed over", async (kind, name, value) => {
    await render({ tunnelType: kind });
    expect(document.activeElement).toBe(field(name));
    expect(field(name).value).toBe(value);
    if (kind === "dynamic") return;
    expect(field(name).selectionEnd! - field(name).selectionStart!).toBe(value.length);
  });

  it("of a saved one has the focus, and is not typed over", async () => {
    seed({
      ...DB,
      tunnelType: { ...DB.tunnelType, config: { ...DB.tunnelType.config, remoteHost: "db.x" } },
    } as TunnelConfig);
    await render({ tunnelId: "db" });
    expect(text("title")).toBe("Shop database");
    expect(document.activeElement).toBe(field("remote-host"));
    expect(field("remote-host").selectionEnd! - field("remote-host").selectionStart!).toBe(0);
  });

  it("names a tunnel without a name, once it is known", async () => {
    await render({ tunnelType: "local" });
    leaveField(field("remote-host"));
    expect(field("name").value).toBe("");
    type("remote-host", "db.internal");
    leaveField(field("remote-host"));
    expect(field("name").value).toBe("db.internal");
    type("remote-host", "other");
    leaveField(field("remote-host"));
    expect(field("name").value).toBe("db.internal");
    expect(text("note")).toBe("Starts only when you start it.");
  });

  it("asks for a connection when there is none, with a way to make one", async () => {
    seedConnectionsRegion({ connections: [] });
    await render({ tunnelType: "local" });
    expect(text("note")).toContain("an SSH connection");
    await press("new-connection");
    expect(actions.openConnectionEditorTab).toHaveBeenCalledWith("new");
    expect(text("sentence")).toContain("through the SSH server");
  });

  it("offers no new connection when there is one", async () => {
    await render({ tunnelType: "local" });
    expect(byTestId("tunnel-editor-new-connection")).toBeNull();
  });
});

describe("who can open it", () => {
  it.each([
    ["local", "localhost:8080 · only this computer", "localhost:80 through Build Box"],
    ["remote", "localhost:8080 · only on Build Box", "localhost:3000 from this computer"],
    [
      "dynamic",
      "socks5://localhost:1080 · only this computer",
      "proxy to SOCKS5, host localhost, port 1080. It then browses through Build Box.",
    ],
  ] as const)("is nobody else for a new %s tunnel", async (kind, address, reaches) => {
    await render({ tunnelType: kind });
    expect(field("bind-here").getAttribute("aria-checked")).toBe("true");
    expect(byTestId("tunnel-editor-warning")).toBeNull();
    expect(text("sentence")).toContain(address);
    expect(text("sentence")).toContain(reaches);
  });

  it("stores what is chosen, and warns", async () => {
    await render({ tunnelType: "local" });
    type("name", "x");
    await press("bind-network");
    expect(text("warning")).toContain("Anyone on your network can reach localhost:80");
    expect(text("sentence")).toContain("192.168.1.20:8080 · anyone on your network");
    await press("bind-address");
    expect(field("address").getAttribute("data-value")).toBe("192.168.1.20");
    await press("save");
    expect(saved()).toMatchObject({ localHost: "192.168.1.20" });
  });

  it("of a remote tunnel is about the server, whose address is typed", async () => {
    await render({ tunnelType: "remote" });
    type("name", "x");
    expect(text("bind")).toContain("Only Build Box itself");
    expect(listNetworkInterfaces).not.toHaveBeenCalled();
    await press("bind-network");
    expect(text("warning")).toContain("if the SSH server allows it (OpenSSH: GatewayPorts)");
    expect(text("sentence")).toContain("if its SSH server allows it");
    await press("bind-address");
    expect(text("note")).toBe("Still needed: the address");
    type("address", "10.0.0.5");
    await press("bind-here");
    await press("save");
    expect(saved()).toMatchObject({ remoteHost: "localhost", remotePort: 8080 });
  });

  it("keeps a saved address that is written in another way", async () => {
    seed({
      ...DB,
      tunnelType: { ...DB.tunnelType, config: { ...DB.tunnelType.config, localHost: "::1" } },
    } as TunnelConfig);
    await render({ tunnelId: "db" });
    expect(field("bind-here").getAttribute("aria-checked")).toBe("true");
    type("name", "y");
    await press("save");
    expect(saved()).toMatchObject({ localHost: "::1" });
  });

  it("starts anew with another kind", async () => {
    await render();
    await press("bind-address");
    await act(async () => byTestId("tunnel-type-remote")!.click());
    expect(field("bind-here").getAttribute("aria-checked")).toBe("true");
  });
});

describe("the footer's still-needed line (#8418)", () => {
  it("names the field the user sees, links it, and says Not saved after a refused Save", async () => {
    await render({ tunnelType: "local" });
    type("remote-host", "");
    expect(text("note")).toMatch(/^Still needed: what to reach/);
    expect(text("note")).not.toContain("a host");
    await press("save-start");
    expect(actions.saveTunnel).not.toHaveBeenCalled();
    expect(text("note")).toMatch(/^Not saved\. Still needed: what to reach/);
    await act(async () => byTestId("tunnel-editor-still-needed-remoteHost")!.click());
    expect(document.activeElement).toBe(field("remote-host"));
  });
});

describe("its port", () => {
  it("is one that no service of this computer is set to", async () => {
    seed(DB);
    useAppStore.setState({ embeddedServers: [{ id: "s", name: "Docs", port: 8080 } as never] });
    await render({ tunnelType: "local" });
    expect(field("local-port").value).toBe("8081");
    type("local-port", "15432");
    expect(text("port-taken")).toBe("Port 15432 is used by “Shop database”. Use 15433");
    await press("use-port");
    expect(field("local-port").value).toBe("15433");
  });

  it("taken is a warning, and the footer says it (#8418)", async () => {
    seed(DB);
    await render({ tunnelType: "local" });
    type("local-port", "15432");
    type("remote-host", "");
    expect(field("port-taken").className).toContain("service-editor__warning");
    expect(field("port-taken").querySelector(".ui-meaning-tone--warning")).not.toBeNull();
    expect(text("note")).toContain("Still needed: what to reach");
    expect(text("note")).toMatch(/ · Port 15432 is taken$/);
  });

  it("of the tunnel itself is not taken, nor the server's of a remote one", async () => {
    seed(DB);
    await render({ tunnelId: "db" });
    expect(byTestId("tunnel-editor-port-taken")).toBeNull();
  });

  it("of a remote tunnel is the server's", async () => {
    seed(DB);
    await render({ tunnelType: "remote" });
    type("local-port", "15432");
    type("remote-port", "15432");
    expect(byTestId("tunnel-editor-port-taken")).toBeNull();
  });

  it("is free again for another kind", async () => {
    seed({
      ...DB,
      tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
    });
    await render();
    await act(async () => byTestId("tunnel-type-dynamic")!.click());
    expect(field("local-port").value).toBe("1081");
  });

  it("on another machine is not this computer's", async () => {
    seed(DB);
    await render({ tunnelType: "local" });
    type("local-port", "15432");
    expect(byTestId("tunnel-editor-port-taken")).not.toBeNull();
    act(() => field("host").focus());
    act(() =>
      field("host").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    );
    const agent = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
      o.textContent?.includes("Edge box")
    )!;
    act(() => agent.focus());
    act(() => agent.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(byTestId("tunnel-editor-port-taken")).toBeNull();
  });

  it("names a remote and a dynamic tunnel by what they are for", async () => {
    await render({ tunnelType: "dynamic" });
    leaveField(field("local-port"));
    expect(field("name").value).toBe("Browse through Build Box");
    expect(field("name").placeholder).toBe("e.g. Office network");
  });
});

describe("a running tunnel", () => {
  it("says when changes apply, and can be restarted with them", async () => {
    seed(DB, "connected");
    await render({ tunnelId: "db" });
    // Said always while it runs (#6117); a restart only when saved
    // changes wait for one (#6774).
    const subtitle = () => document.querySelector("[data-testid='tunnel-editor-subtitle']");
    expect(subtitle()?.textContent).toContain("· Running");
    expect(subtitle()?.textContent).not.toContain("Restart");
    act(() =>
      useAppStore.setState((s) => ({
        tunnelStates: { db: { ...s.tunnelStates.db, restartPending: true } },
      }))
    );
    expect(subtitle()?.textContent).toContain("Running. Restart to apply your changes.");
    // Activity is not where changes are made: the hint stays on Settings (#6259).
    act(() => useEditorViews.getState().show("db", "activity"));
    expect(subtitle()?.textContent).not.toContain("Running");
    act(() => useEditorViews.getState().show("db", "settings"));
    expect(subtitle()?.textContent).toContain("Restart to apply your changes.");
    type("local-port", "15433");
    expect(text("note")).toBe("Changes apply when it restarts.");
    expect(text("save")).toBe("Save, apply later");
    expect(text("save-start")).toBe("Save and restart");
    await press("save-start");
    expect(actions.reconnectTunnel).toHaveBeenCalledWith("db");
    expect(actions.startTunnel).not.toHaveBeenCalled();
    expect(actions.closeTab).toHaveBeenCalledWith(TAB, "p");
  });

  it("a stopped one is started", async () => {
    seed(DB);
    await render({ tunnelId: "db" });
    type("local-port", "15433");
    expect(text("note")).toBe("Starts only when you start it.");
    expect(text("save-start")).toBe("Save and start");
    await press("save-start");
    expect(actions.startTunnel).toHaveBeenCalledWith("db");
  });
});

describe("Save and restart while it runs (#7873)", () => {
  /** A connected tunnel, `open` people connected through it, saved changes waiting or not. */
  const running = (open: number, restartPending = false) =>
    useAppStore.setState({
      tunnels: [DB],
      tunnelStates: {
        db: {
          tunnelId: "db",
          status: "connected",
          stats: {
            bytesSent: 0,
            bytesReceived: 0,
            activeConnections: open,
            totalConnections: open,
          },
          restartPending,
        },
      },
    });
  const dialog = () => byTestId("confirm-service-lifecycle-dialog");
  const disabled = (name: string) => field(name)?.getAttribute("aria-disabled");

  it("asks first when someone is connected, as the row's Restart does", async () => {
    running(2);
    await render({ tunnelId: "db" });
    type("local-port", "15433");
    await press("save-start");
    expect(dialog()?.textContent).toContain("Restart “Shop database”?");
    expect(actions.saveTunnel).not.toHaveBeenCalled();
    expect(actions.reconnectTunnel).not.toHaveBeenCalled();
    await act(async () => byTestId("confirm-service-lifecycle-confirm")!.click());
    await flushAsync();
    expect(saved().localPort).toBe(15433);
    expect(actions.reconnectTunnel).toHaveBeenCalledWith("db");
    expect(actions.closeTab).toHaveBeenCalledWith(TAB, "p");
  });

  it("keeps the editor and the tunnel as they are when the ask is cancelled", async () => {
    running(1);
    await render({ tunnelId: "db" });
    type("local-port", "15433");
    await press("save-start");
    await act(async () => byTestId("confirm-service-lifecycle-cancel")!.click());
    await flushAsync();
    expect(dialog()).toBeNull();
    expect(actions.saveTunnel).not.toHaveBeenCalled();
    expect(actions.reconnectTunnel).not.toHaveBeenCalled();
    expect(actions.closeTab).not.toHaveBeenCalled();
  });

  it("restarts at once when nobody is connected", async () => {
    running(0);
    await render({ tunnelId: "db" });
    type("local-port", "15433");
    await press("save-start");
    expect(dialog()).toBeNull();
    expect(actions.reconnectTunnel).toHaveBeenCalledWith("db");
  });

  it("does nothing to it while nothing changed, and says so", async () => {
    running(2);
    await render({ tunnelId: "db" });
    expect(text("note")).toBe("No changes yet.");
    expect(disabled("save")).toBe("true");
    expect(disabled("save-start")).toBe("true");
    await press("save-start");
    await press("save");
    expect(dialog()).toBeNull();
    expect(actions.saveTunnel).not.toHaveBeenCalled();
    expect(actions.reconnectTunnel).not.toHaveBeenCalled();
    expect(actions.closeTab).not.toHaveBeenCalled();
  });

  it("with saved changes waiting, only restarts, after the same ask", async () => {
    running(1, true);
    await render({ tunnelId: "db" });
    expect(text("note")).toBe("Changes apply when it restarts.");
    expect(disabled("save")).toBe("true");
    expect(text("save-start")).toBe("Restart");
    await press("save-start");
    expect(dialog()?.textContent).toContain("Restart “Shop database”?");
    await act(async () => byTestId("confirm-service-lifecycle-confirm")!.click());
    await flushAsync();
    expect(actions.saveTunnel).not.toHaveBeenCalled();
    expect(actions.reconnectTunnel).toHaveBeenCalledWith("db");
  });

  it("says that changes apply when it restarts, and the start mode once stopped", async () => {
    running(0);
    await render({ tunnelId: "db" });
    type("name", "Shop DB");
    expect(text("note")).toBe("Changes apply when it restarts.");
    expect(disabled("save")).toBe("false");
    act(() => seed(DB));
    await flushAsync();
    expect(text("note")).toBe("Starts only when you start it.");
  });
});

it("starts as chosen", async () => {
  await render({ tunnelType: "dynamic" });
  type("name", "Proxy");
  expect(text("form")).toContain("Start when a session to Build Box opens");
  // A new one reconnects, as connections do.
  expect(field("reconnect").getAttribute("aria-checked")).toBe("true");
  await press("auto-start");
  await press("save");
  expect(actions.saveTunnel.mock.calls[0][0]).toMatchObject({
    autoStart: true,
    startWithConnection: false,
    reconnectOnDisconnect: true,
  });
});

describe("the start mode beside Save (#6221)", () => {
  it("of a saved one that starts only by hand", async () => {
    seed(DB);
    await render({ tunnelId: "db" });
    expect(text("note")).toBe("Starts only when you start it.");
  });

  it("of a saved one that starts with termiHub", async () => {
    seed({ ...DB, autoStart: true });
    await render({ tunnelId: "db" });
    expect(text("note")).toBe("Starts when termiHub starts.");
  });

  it("follows the start options as they change", async () => {
    seed(DB);
    await render({ tunnelId: "db" });
    await press("start-with-connection");
    expect(text("note")).toBe("Starts when a session to Build Box opens.");
    await press("auto-start");
    expect(text("note")).toBe("Starts when termiHub starts or a session to Build Box opens.");
    await press("start-with-connection");
    expect(text("note")).toBe("Starts when termiHub starts.");
    await press("auto-start");
    expect(text("note")).toBe("Starts only when you start it.");
  });

  it("gives way to what is missing while it cannot save", async () => {
    await render({ tunnelType: "local" });
    type("remote-host", "");
    expect(text("note")).toContain("Still needed");
  });
});

it("a saved tunnel keeps how it reconnects", async () => {
  seed(DB);
  await render({ tunnelId: "db" });
  expect(field("reconnect").getAttribute("aria-checked")).toBe("false");
});

it("has no accessibility violations, with the kinds, a warning, an error and the path", async () => {
  await render();
  await press("bind-network");
  await press("show-path");
  await press("save-start");
  expect(await checkA11y()).toHaveNoViolations();
});

describe("Settings and Activity (#6028, slice 9)", () => {
  const tab = (view: string) => byTestId(`service-editor-view-${view}`) as HTMLElement | null;

  it("a new one has only Settings", async () => {
    await render({ tunnelType: "local" });
    expect(tab("activity")).toBeNull();
    expect(field("activity")).toBeNull();
  });

  it("a saved one opens where it was asked for, and keeps its draft across both", async () => {
    seed(DB, "connected");
    useEditorViews.getState().show("db", "activity");
    await render({ tunnelId: "db" });
    expect(tab("activity")!.getAttribute("aria-selected")).toBe("true");
    expect(field("activity")).not.toBeNull();
    expect(field("form").hidden).toBe(true);
    expect(byTestId("service-activity-state")!.textContent).toBe("Running");

    await act(async () => tab("settings")!.click());
    expect(field("form").hidden).toBe(false);
    expect(field("activity")).toBeNull();
    type("name", "Renamed");
    await act(async () => tab("activity")!.click());
    await act(async () => tab("settings")!.click());
    expect(field("name").value).toBe("Renamed");
    expect(await checkA11y()).toHaveNoViolations();
  });
});
