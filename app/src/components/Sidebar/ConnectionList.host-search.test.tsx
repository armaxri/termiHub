/**
 * A Connections search naming a host it has not saved (#8467): the
 * no-results block offers "Connect to <host>" (Recent's quick connect) and
 * "Save as new connection…" (the editor filled in); a search that is not a
 * host keeps the plain state.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider, toast } from "@/components/ui";
import type { SavedConnection, RemoteAgentDefinition } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";

type AppState = ReturnType<typeof useAppStore.getState>;

const connect = vi.fn((_connection: SavedConnection) =>
  Promise.resolve({ status: "opened" as const, tabId: "t", sessionId: null })
);
vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect }),
}));

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

vi.mock("./AgentNode", () => ({
  AgentNode: ({ agent }: { agent: RemoteAgentDefinition }) =>
    React.createElement("div", { "data-testid": `agent-node-${agent.id}` }),
}));

const saved: SavedConnection = {
  id: "web",
  name: "Web server",
  folderId: null,
  config: { type: "ssh", config: { host: "web.example.com", port: 22, username: "deploy" } },
};

setupConnectionsRegion();
setupSettingsRegion();

let container: HTMLDivElement;
let root: Root;
let openConnectionEditorTab: ReturnType<typeof vi.fn<AppState["openConnectionEditorTab"]>>;

const q = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

async function render() {
  openConnectionEditorTab = vi.fn<AppState["openConnectionEditorTab"]>();
  useAppStore.setState({ ...useAppStore.getInitialState(), openConnectionEditorTab });
  seedSettings({
    version: "1",
    externalConnectionFiles: [],
    powerMonitoringEnabled: false,
    fileBrowserEnabled: false,
    experimentalFeaturesEnabled: false,
    defaultUser: undefined,
    defaultSshKeyPath: undefined,
  });
  seedConnectionsRegion({ connections: [saved] });
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionList />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

function search(value: string) {
  const input = q("connection-filter-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ConnectionList — search for an unsaved host (#8467)", () => {
  it("offers Connect to and Save as new connection beside Clear search", async () => {
    await render();
    search("ops@newhost.example");
    expect(q("connections-filter-empty")).not.toBeNull();
    expect(q("connections-filter-empty-connect")!.textContent).toBe(
      "Connect to ops@newhost.example"
    );
    expect(q("connections-filter-empty-save")!.textContent).toBe("Save as new connection…");
    expect(q("connections-filter-empty-clear")).not.toBeNull();
  });

  it("cuts a long host in its middle, with the full host in its tooltip (#9022)", async () => {
    await render();
    const host = "ops@build-server-frankfurt-01.internal.example.com";
    search(host);
    const button = q("connections-filter-empty-connect")!;
    expect(button.textContent).toBe(`Connect to ${host}`);
    // The shared middle cut: the head ellipsizes, the domain's end stays.
    const cut = button.querySelector<HTMLElement>(".ui-truncate--middle");
    expect(cut).not.toBeNull();
    const tail = cut!.querySelector(".ui-truncate__tail")!.textContent ?? "";
    expect(tail.length).toBeGreaterThan(0);
    expect(host.endsWith(tail)).toBe(true);
    expect(cut!.querySelector(".ui-truncate__head")!.textContent + tail).toBe(host);
    // Clipped: a hover names the host in full in the shared tooltip.
    const head = cut!.querySelector<HTMLElement>(".ui-truncate__head")!;
    Object.defineProperty(head, "scrollWidth", { configurable: true, value: 300 });
    Object.defineProperty(head, "clientWidth", { configurable: true, value: 80 });
    act(() => {
      cut!.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    const armed = button.querySelector<HTMLElement>(".ui-truncate--middle")!;
    const armedHead = armed.querySelector<HTMLElement>(".ui-truncate__head")!;
    Object.defineProperty(armedHead, "scrollWidth", { configurable: true, value: 300 });
    Object.defineProperty(armedHead, "clientWidth", { configurable: true, value: 80 });
    act(() => {
      armed.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(host);
  });

  it("Connect opens an SSH quick connect to the host", async () => {
    await render();
    search("ops@newhost.example:2200");
    await act(async () => {
      q("connections-filter-empty-connect")!.click();
    });
    expect(connect).toHaveBeenCalledTimes(1);
    const synthetic = connect.mock.calls[0][0];
    expect(synthetic.id).toBe("");
    expect(synthetic.config).toMatchObject({
      type: "ssh",
      config: { host: "newhost.example", port: 2200, username: "ops", authMethod: "key" },
    });
  });

  // #9356: the connect gets the defaults a new SSH connection gets.
  it("Connect uses Settings' Default user and Default SSH key", async () => {
    await render();
    seedSettings({ defaultUser: "deploy", defaultSshKeyPath: "~/.ssh/id_work" });
    search("newhost.example:2200");
    await act(async () => {
      q("connections-filter-empty-connect")!.click();
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect.mock.calls[0][0].config).toMatchObject({
      type: "ssh",
      config: {
        host: "newhost.example",
        port: 2200,
        username: "deploy",
        authMethod: "key",
        keyPath: "~/.ssh/id_work",
      },
    });
  });

  it("Connect without a user or Default user says so and does not connect", async () => {
    const failureSpy = vi.spyOn(toast, "failure").mockImplementation(() => "id");
    await render();
    search("newhost.example:2200");
    await act(async () => {
      q("connections-filter-empty-connect")!.click();
    });
    expect(connect).not.toHaveBeenCalled();
    expect(failureSpy).toHaveBeenCalledWith({
      title: "Couldn't connect to newhost.example",
      reason: "No user name to sign in with.",
      next: "Add user@ or set a default user in Settings.",
    });
    failureSpy.mockRestore();
  });

  it("Save as new connection opens the editor filled in", async () => {
    await render();
    search("ops@newhost.example");
    act(() => q("connections-filter-empty-save")!.click());
    expect(openConnectionEditorTab).toHaveBeenCalledWith("new", null, undefined, {
      type: "ssh",
      config: { host: "newhost.example", username: "ops" },
    });
  });

  it("a search that is not a host keeps the plain no-results state", async () => {
    await render();
    search("zzzz");
    expect(q("connections-filter-empty")).not.toBeNull();
    expect(q("connections-filter-empty-connect")).toBeNull();
    expect(q("connections-filter-empty-save")).toBeNull();
    expect(q("connections-filter-empty-clear")).not.toBeNull();
  });

  it("a host that matches a saved connection shows the match, not the offer", async () => {
    await render();
    search("web.example.com");
    expect(q("connections-filter-empty")).toBeNull();
    expect(q("connections-filter-empty-connect")).toBeNull();
  });
});
