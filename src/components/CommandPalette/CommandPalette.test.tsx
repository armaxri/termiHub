/**
 * Tests for the command palette (#1484): fuzzy matching across commands and
 * saved connections, Enter to run/connect, and keyboard navigation.
 *
 * The connect flow itself is covered by useConnectSavedConnection's own tests;
 * here it is mocked so the palette's wiring (which entry, closing on activate)
 * is verified in isolation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { toast } from "@/components/ui";
import { useServicesView } from "@/components/ServicesSidebar/servicesView";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { getAllLeaves } from "@/utils/panelTree";
import { CommandPalette } from "./CommandPalette";
import type { SavedConnection } from "@/types/connection";
import { layoutState } from "@/test/layoutState";
import { installBroadcastHarness } from "@/test/broadcastHarness";
import { ensureBroadcastSubscribed } from "@/store/broadcastBridge";
import { OPEN_RUN_AUTOMATION_EVENT } from "@/services/contextCommands";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import type { Automation } from "@/types/generated/Automation";
import { getActionAccelerator } from "@/services/keybindings";
import { clearPaletteRecents } from "./paletteRecents";

const { connectSpy } = vi.hoisted(() => ({
  connectSpy: vi.fn((_connection: unknown) => Promise.resolve()),
}));

vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: connectSpy }),
}));

function sshConn(id: string, name: string, host: string): SavedConnection {
  return {
    id,
    name,
    folderId: null,
    config: { type: "ssh", config: { host, username: "user", authMethod: "agent" } },
  };
}

function automation(id: string, name: string, over: Partial<Automation> = {}): Automation {
  return {
    id,
    name,
    tags: [],
    steps: [{ kind: "send-command", command: "echo hi" }],
    triggers: [],
    createdAt: "2026-09-26T00:00:00Z",
    updatedAt: "2026-09-26T00:00:00Z",
    ...over,
  };
}

let container: HTMLDivElement;
let root: Root;

/**
 * Mount the palette and let its async mount work (the connections-region
 * subscription resolving and fanning its snapshot) settle inside `act()`.
 */
async function render() {
  await act(async () => {
    root.render(React.createElement(CommandPalette));
  });
  await flushAsync();
}

/** Update the store while the palette is mounted, flushing the re-render in `act()`. */
function setStore(partial: Partial<ReturnType<typeof useAppStore.getState>>) {
  act(() => {
    useAppStore.setState(partial);
  });
}

function getInput(): HTMLInputElement {
  const el = document.querySelector<HTMLInputElement>('[data-testid="command-palette-input"]');
  if (!el) throw new Error("command palette input not found");
  return el;
}

function typeInto(value: string) {
  const input = getInput();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function keydown(key: string) {
  act(() => {
    getInput().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

function activeLabel(): string | null {
  return (
    document.querySelector('[role="option"][aria-selected="true"] .command-palette__label')
      ?.textContent ?? null
  );
}

setupConnectionsRegion();

beforeEach(async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  clearPaletteRecents();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    commandPaletteOpen: true,
  });
  seedConnectionsRegion({
    connections: [
      sshConn("c1", "Production Server", "prod.example.com"),
      sshConn("c2", "Staging Box", "staging.example.com"),
    ],
  });
  await render();
}, 10000);

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe("CommandPalette", () => {
  it("ranks a fuzzy-matched command to the top", () => {
    typeInto("new term");
    expect(activeLabel()).toBe("New terminal");
  });

  it("ranks a fuzzy-matched connection to the top", () => {
    typeInto("production");
    expect(activeLabel()).toBe("Production Server");
  });

  it("matches a connection by host", () => {
    typeInto("staging.example");
    expect(activeLabel()).toBe("Staging Box");
  });

  it("shows the command's effective accelerator on its row (#4013)", () => {
    typeInto("new term");
    const expected = getActionAccelerator("new-terminal");
    // The default binding exists, so the row must render it — not a blank slot.
    expect(expected).toBeTruthy();
    const row = document.querySelector('[data-testid="command-palette-item-command:new-terminal"]');
    expect(row).not.toBeNull();
    expect(row?.querySelector(".command-palette__accelerator")?.textContent).toBe(expected);
    // A command row carries an accelerator, never a connection-type badge.
    expect(row?.querySelector(".command-palette__type")).toBeNull();
  });

  it("shows the connection-type badge on a saved connection's row (#4013)", () => {
    typeInto("production");
    const row = document.querySelector('[data-testid="command-palette-item-connection:c1"]');
    expect(row).not.toBeNull();
    expect(row?.querySelector(".command-palette__label")?.textContent).toBe("Production Server");
    // Sentence case, no all-caps badge (#6183, files-4): the type's own name,
    // or its id while the registry has none.
    expect(row?.querySelector(".command-palette__type")?.textContent).toBe("ssh");
    act(() =>
      useAppStore.setState({
        connectionTypes: [{ typeId: "ssh", displayName: "SSH" } as never],
      })
    );
    expect(row?.querySelector(".command-palette__type")?.textContent).toBe("SSH");
    // A connection row has no accelerator.
    expect(row?.querySelector(".command-palette__accelerator")).toBeNull();
  });

  it("runs the highlighted command on Enter and closes", () => {
    const addLocalShellTab = vi.fn(() => "tab-1");
    setStore({ addLocalShellTab });
    typeInto("new terminal");
    keydown("Enter");
    expect(addLocalShellTab).toHaveBeenCalledWith();
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it("moves focus into the view a Show command opens, not back to the terminal (#7171)", async () => {
    const shell = document.createElement("div");
    shell.innerHTML =
      '<aside class="sidebar" data-view="files"><input aria-label="Filter files" /></aside>' +
      '<main class="terminal-view"><textarea class="xterm-helper-textarea"></textarea></main>';
    document.body.appendChild(shell);
    try {
      typeInto("show file browser");
      expect(activeLabel()).toBe("Show file browser");
      keydown("Enter");
      await vi.waitFor(() => {
        expect(document.activeElement?.getAttribute("aria-label")).toBe("Filter files");
      });
      expect(useAppStore.getState().sidebarView).toBe("files");
      // The palette's close does not pull focus back afterwards.
      await flushAsync();
      await flushAsync();
      expect(shell.querySelector("aside.sidebar")?.contains(document.activeElement)).toBe(true);
    } finally {
      shell.remove();
    }
  });

  describe("network tools (#7089)", () => {
    const keys = () =>
      Array.from(document.querySelectorAll('[data-testid^="command-palette-item-"]')).map((row) =>
        row.getAttribute("data-testid")?.replace("command-palette-item-", "")
      );

    it.each([
      ["ping", "network-tool-ping"],
      ["dns", "network-tool-dns-lookup"],
      ["nslookup", "network-tool-dns-lookup"],
      ["dig", "network-tool-dns-lookup"],
      ["traceroute", "network-tool-traceroute"],
      ["tracert", "network-tool-traceroute"],
      ["port", "network-tool-port-scanner"],
      ["check port", "network-tool-port-scanner"],
      ["scan ports", "network-tool-port-scanner"],
      ["sweep", "network-tool-ping-sweep"],
      ["wake", "network-tool-wol"],
    ])("finds %s", (word, id) => {
      typeInto(word);
      expect(keys()).toContain(`command:${id}`);
    });

    it("opens the tool's tab on Enter, as the Network tools view does", () => {
      const openNetworkDiagnosticTab = vi.fn();
      setStore({ openNetworkDiagnosticTab });
      typeInto("dns lookup");
      expect(activeLabel()).toBe("DNS lookup…");
      keydown("Enter");
      expect(openNetworkDiagnosticTab).toHaveBeenCalledWith("dns-lookup");
    });

    it("names the port tool Port check", () => {
      typeInto("port check");
      expect(activeLabel()).toBe("Port check…");
    });
  });

  describe("services (#6028)", () => {
    const keys = () =>
      Array.from(document.querySelectorAll('[data-testid^="command-palette-item-"]')).map((row) =>
        row.getAttribute("data-testid")?.replace("command-palette-item-", "")
      );

    it.each(["tunnel", "server", "forward", "proxy", "share", "embedded", "socks", "ftp"])(
      "are found as %s",
      (word) => {
        typeInto(word);
        expect(keys()).toContain("command:show-services");
      }
    );

    it("shows the view, and leaves it when it shows", () => {
      const setSidebarView = vi.fn();
      setStore({ setSidebarView, sidebarView: "files", sidebarCollapsed: false });
      typeInto("show services");
      keydown("Enter");
      expect(setSidebarView.mock.calls).toEqual([["services"]]);

      setStore({ sidebarView: "services", commandPaletteOpen: true });
      act(() => typeInto("show services"));
      keydown("Enter");
      expect(setSidebarView).toHaveBeenCalledTimes(1);
    });

    it("starts and stops each service, and says what a stop cuts off (slice 6)", async () => {
      const stats = (active: number) => ({
        bytesSent: 0,
        bytesReceived: 0,
        activeConnections: active,
        totalConnections: active,
      });
      const startTunnel = vi.fn(() => Promise.resolve());
      const stopEmbeddedServer = vi.fn(() => Promise.reject(new Error("no")));
      const error = vi.spyOn(toast, "error");
      setStore({
        startTunnel,
        stopEmbeddedServer,
        tunnels: [
          {
            id: "db",
            name: "Shop database",
            sshConnectionId: "c",
            tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
            autoStart: false,
            reconnectOnDisconnect: true,
          },
        ],
        tunnelStates: {},
        embeddedServers: [
          {
            id: "web",
            name: "Release builds",
            serverType: "http",
            rootDirectory: "/srv",
            bindHost: "127.0.0.1",
            port: 8080,
            autoStart: false,
            readOnly: true,
          },
        ],
        embeddedServerStates: { web: { serverId: "web", status: "running", stats: stats(2) } },
      });
      typeInto("start service: shop");
      expect(activeLabel()).toBe("Start service: Shop database");
      keydown("Enter");
      expect(startTunnel).toHaveBeenCalledWith("db");
      setStore({ commandPaletteOpen: true });
      typeInto("stop service: release");
      expect(activeLabel()).toBe("Stop service: Release builds (2 connected)");
      keydown("Enter");
      await act(async () => Promise.resolve());
      expect(stopEmbeddedServer).toHaveBeenCalledWith("web");
      expect(error).toHaveBeenCalledWith("Couldn't stop Release builds", { description: "no" });
      error.mockRestore();
    });

    it("retries what failed and stops what waits, of both kinds (slice 6)", () => {
      const stats = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
      const startEmbeddedServer = vi.fn(() => Promise.resolve());
      const stopTunnel = vi.fn(() => Promise.resolve());
      setStore({
        startEmbeddedServer,
        stopTunnel,
        tunnels: [
          {
            id: "db",
            name: "Shop database",
            sshConnectionId: "c",
            tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
            autoStart: false,
            reconnectOnDisconnect: true,
          },
        ],
        tunnelStates: { db: { tunnelId: "db", status: "waiting", stats } },
        embeddedServers: [
          {
            id: "web",
            name: "Release builds",
            serverType: "http",
            rootDirectory: "/srv",
            bindHost: "127.0.0.1",
            port: 8080,
            autoStart: false,
            readOnly: true,
          },
        ],
        embeddedServerStates: { web: { serverId: "web", status: "error", error: "x", stats } },
      });
      typeInto("start service: release");
      expect(activeLabel()).toBe("Start service: Release builds");
      keydown("Enter");
      expect(startEmbeddedServer).toHaveBeenCalledWith("web");
      setStore({ commandPaletteOpen: true });
      typeInto("stop service: shop");
      expect(activeLabel()).toBe("Stop service: Shop database");
      keydown("Enter");
      expect(stopTunnel).toHaveBeenCalledWith("db");
    });

    it("stops all of them through the sidebar, which asks first (slice 6)", () => {
      const setSidebarView = vi.fn();
      setStore({ setSidebarView, sidebarView: "files", sidebarCollapsed: false });
      typeInto("stop all services");
      keydown("Enter");
      expect(useServicesView.getState().stopAllRequested).toBe(true);
      expect(setSidebarView).toHaveBeenCalledWith("services");
      useServicesView.getState().takeStopAll();
    });

    it("makes a new one", () => {
      const openTunnelEditorTab = vi.fn();
      setStore({ openTunnelEditorTab });
      typeInto("reach something through");
      const label = "New service: Reach something through a server · SSH tunnel, local (ssh -L)";
      expect(activeLabel()).toBe(label);
      typeInto("such as a database");
      expect(activeLabel()).toBe(label);
      keydown("Enter");
      expect(openTunnelEditorTab).toHaveBeenCalledWith(null, { tunnelType: "local" });
    });
  });

  describe("automations (#5818, slice 11)", () => {
    const steps: Automation = automation("wf-1", "Deploy", {
      steps: [{ kind: "send-command", command: "echo hi" }],
    });
    const typed: Automation = automation("m-1", "Login", {
      steps: [{ kind: "type-keys", chunks: [{ data: "a", delayMs: 0 }] }],
      tags: ["credentials"],
    });
    const runAutomation = vi.fn(() => Promise.resolve());

    /** The library, and an active terminal unless `terminal` is null. */
    function seed(terminal: string | null = "prod-web"): void {
      setStore({ runAutomation, ...automationLibraryState([steps, typed]) });
      if (terminal === null) return;
      act(() => {
        const id = useAppStore
          .getState()
          .addTab(terminal, "local", undefined, { contentType: "terminal" });
        const panel = getAllLeaves(layoutState().rootPanel).find((p) =>
          p.tabs.some((t) => t.id === id)
        )!;
        useAppStore.getState().setActivePanel(panel.id);
        useAppStore.getState().setActiveTab(id, panel.id);
      });
    }
    const row = (id: string) =>
      document.querySelector(`[data-testid="command-palette-item-automation:${id}"]`);

    it("leads with the name and ends with what Enter does, and where (A-048, #6700)", () => {
      seed();
      typeInto("deploy");
      expect(activeLabel()).toBe("Deploy");
      expect(row("wf-1")?.querySelector(".command-palette__target")?.textContent).toBe(
        "Run in prod-web"
      );
      // The name comes first and no step count shows (#5519, #6700).
      expect(row("wf-1")?.querySelector(".command-palette__verb")).toBeNull();
      expect(row("wf-1")?.textContent).not.toMatch(/\bsteps?\b/);
      expect(row("wf-1")?.textContent).not.toMatch(/macro|workflow/i);
      typeInto("login");
      expect(activeLabel()).toBe("Login");
      expect(document.querySelectorAll('[data-testid*="item-automation:"]')).toHaveLength(1);
    });

    it.each([
      ["run automation: deploy", "Deploy"],
      ["run macro: login", "Login"],
      ["run workflow: deploy", "Deploy"],
      // Either old word finds either of them.
      ["run macro: deploy", "Deploy"],
      ["run workflow: login", "Login"],
      ["credentials", "Login"],
    ])("is found by %s", (query, name) => {
      seed();
      typeInto(query);
      expect(activeLabel()).toBe(name);
    });

    it.each([
      ["record macro", "Start recording in prod-web"],
      ["play macro", "Run automation…"],
    ])("the command once called %s is %s", (query, label) => {
      seed();
      typeInto(query);
      expect(activeLabel()).toBe(label);
    });

    it.each([
      ["deploy", "wf-1"],
      ["login", "m-1"],
    ])("runs %s through the one entry point, from the palette", (query, id) => {
      seed();
      typeInto(query);
      keydown("Enter");
      expect(runAutomation).toHaveBeenCalledWith(id, { origin: "palette" });
      expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    });

    it("says what is typed, whether triggers are off, and what cannot run (A-048)", () => {
      const target = (id: string) =>
        row(id)?.querySelector(".command-palette__target")?.textContent;
      seed();
      setStore({
        ...automationLibraryState([
          typed,
          {
            ...steps,
            triggers: [{ kind: "hotkey", binding: "F9" }],
            triggersEnabled: false,
          },
          automation("new-1", "Deploy later", {
            steps: [{ kind: "future-step" }] as unknown as Automation["steps"],
          }),
        ]),
      });
      typeInto("login");
      expect(target("m-1")).toBe("Run in prod-web");
      typeInto("deploy");
      expect(target("wf-1")).toBe("Run in prod-web · triggers off");
      expect(target("new-1")).toBe("Cannot run: needs a newer termiHub");
      typeInto("deploy later");
      keydown("Enter");
      expect(runAutomation).not.toHaveBeenCalled();
    });

    it("says on the target line that a tolerated deleted automation is skipped (#6937)", () => {
      const target = (id: string) =>
        row(id)?.querySelector(".command-palette__target")?.textContent;
      seed();
      setStore({
        ...automationLibraryState([
          automation("skip-1", "Deploy and check", {
            steps: [
              { kind: "send-command", command: "make deploy" },
              { kind: "run-automation", automationId: "gone", continueOnError: true },
            ],
          }),
          automation("stop-1", "Deploy and stop", {
            steps: [{ kind: "run-automation", automationId: "gone" }],
          }),
        ]),
      });
      typeInto("deploy and");
      expect(target("skip-1")).toBe("Run in prod-web · step 2 will be skipped");
      // Refused before step 1 (#6925): the reason, not the notice.
      expect(target("stop-1")).toBe("Cannot run: runs a deleted automation");
      typeInto("deploy and check");
      keydown("Enter");
      expect(runAutomation).toHaveBeenCalledWith("skip-1", { origin: "palette" });
    });

    it("asks where without an active terminal", () => {
      const asked: unknown[] = [];
      const listen = (e: Event) => asked.push((e as CustomEvent).detail);
      window.addEventListener(OPEN_RUN_AUTOMATION_EVENT, listen);
      seed(null);
      typeInto("deploy");
      // Nothing is open, so there is nothing to choose from (C-024).
      expect(row("wf-1")?.querySelector(".command-palette__target")?.textContent).toBe(
        "open a terminal first"
      );
      keydown("Enter");
      window.removeEventListener(OPEN_RUN_AUTOMATION_EVENT, listen);
      expect(asked).toEqual([{ automationId: "wf-1" }]);
      expect(runAutomation).not.toHaveBeenCalled();
    });
  });

  it("lists saved workspaces and launches the highlighted one on Enter", () => {
    const launchWorkspace = vi.fn(() => Promise.resolve());
    setStore({
      launchWorkspace,
      workspaces: [{ id: "ws-1", name: "Dev Layout", connectionCount: 2 }],
    });
    typeInto("launch workspace: dev");
    expect(activeLabel()).toBe("Dev Layout");
    keydown("Enter");
    expect(launchWorkspace).toHaveBeenCalledWith("ws-1");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it("lists workspaces by name with a kind tag and still finds them by the verb (#5530)", () => {
    setStore({ workspaces: [{ id: "ws-1", name: "Dev Layout", connectionCount: 2 }] });
    typeInto("dev layout");
    expect(activeLabel()).toBe("Dev Layout");
    const item = document.querySelector('[data-testid="command-palette-item-workspace:ws-1"]');
    expect(item?.querySelector(".command-palette__label")?.textContent).toBe("Dev Layout");
    expect(item?.querySelector(".command-palette__type")?.textContent).toBe("Workspace");
    typeInto("launch workspace");
    expect(activeLabel()).toBe("Dev Layout");
  });

  it("asks to confirm a workspace launch that would end live sessions (UX2-002)", () => {
    const launchWorkspace = vi.fn(() => Promise.resolve());
    setStore({
      launchWorkspace,
      workspaces: [{ id: "ws-1", name: "Dev Layout", connectionCount: 2 }],
    });
    act(() => {
      useAppStore.getState().addTab("live", "local");
      const tab = getAllLeaves(layoutState().rootPanel)[0].tabs[0];
      useAppStore.getState().setTabSessionId(tab.id, "sess-live");
    });
    typeInto("launch workspace: dev");
    keydown("Enter");
    expect(launchWorkspace).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWorkspaceLaunch).toMatchObject({ id: "ws-1", count: 1 });
  });

  it("connects the highlighted connection on Enter and closes", () => {
    typeInto("production");
    keydown("Enter");
    expect(connectSpy).toHaveBeenCalledOnce();
    expect(connectSpy.mock.calls[0][0]).toMatchObject({ id: "c1", name: "Production Server" });
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("moves the selection with the arrow keys", () => {
    // Empty query lists commands first; the first command is initially active.
    const firstActive = activeLabel();
    keydown("ArrowDown");
    expect(activeLabel()).not.toBe(firstActive);
  });

  it("closes on Escape", () => {
    keydown("Escape");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("shows an empty state when nothing matches", () => {
    typeInto("zzzznomatch");
    expect(document.querySelector('[data-testid="command-palette-empty"]')).not.toBeNull();
  });

  it("surfaces a context-bound command disabled when no target applies", () => {
    // The initial state has an empty active panel, so Close tab has no target.
    typeInto("close tab");
    expect(activeLabel()).toBe("Close tab");
    const active = document.querySelector('[role="option"][aria-selected="true"]');
    expect(active?.getAttribute("aria-disabled")).toBe("true");
  });

  it("does not run a disabled context command on Enter and keeps the palette open", () => {
    typeInto("close tab");
    keydown("Enter");
    expect(useAppStore.getState().commandPaletteOpen).toBe(true);
  });

  describe("a disabled command says why (#6478)", () => {
    const closeTab = () =>
      document.querySelector<HTMLElement>('[data-testid="command-palette-item-command:close-tab"]');

    it("shows the reason on the row, not only on hover", () => {
      typeInto("close tab");
      const reason = closeTab()?.querySelector(".command-palette__reason");
      expect(reason?.textContent).toBe("No tab open");
      expect(closeTab()?.getAttribute("title")).toBeNull();
    });

    it("gives the reason to a screen reader on the option and when arrowed onto", () => {
      typeInto("close tab");
      const row = closeTab()!;
      const describedBy = row.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy!)?.textContent).toBe("No tab open");
      const status = document.querySelector('[data-testid="command-palette-unavailable"]');
      expect(status?.getAttribute("aria-live")).toBe("polite");
      expect(status?.textContent).toBe("Close tab: No tab open");
    });

    it("says nothing while the highlighted entry can run", () => {
      typeInto("new terminal");
      expect(
        document.querySelector('[data-testid="command-palette-unavailable"]')?.textContent
      ).toBe("");
      const row = document.querySelector(
        '[data-testid="command-palette-item-command:new-terminal"]'
      );
      expect(row?.querySelector(".command-palette__reason")).toBeNull();
      expect(row?.hasAttribute("aria-describedby")).toBe(false);
    });

    it("is drawn in the disabled colour, not italic or faded", () => {
      const css = readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), "CommandPalette.css"),
        "utf8"
      );
      const rule = css.match(/\.command-palette__item--disabled\s*\{([^}]*)\}/)?.[1] ?? "";
      expect(rule).toMatch(/color:\s*var\(--text-disabled\)/);
      expect(rule).not.toMatch(/italic/);
      expect(rule).not.toMatch(/opacity/);
    });
  });

  describe("the empty list in parts (#6478)", () => {
    const sectionLabels = () =>
      Array.from(document.querySelectorAll(".command-palette__section-label"), (el) =>
        el.textContent?.trim()
      );
    const sectionKeys = (id: string) =>
      Array.from(
        document.querySelectorAll(
          `[data-testid="command-palette-section-${id}"] + [role="group"] [role="option"]`
        ),
        (el) => el.getAttribute("data-testid")?.replace("command-palette-item-", "")
      );

    it("labels connections, commands and services, each group named for a screen reader", () => {
      expect(sectionLabels()).toEqual(["Connections", "Commands", "Services"]);
      const groups = document.querySelectorAll('[role="listbox"] [role="group"]');
      expect(groups).toHaveLength(3);
      for (const group of groups) {
        const label = document.getElementById(group.getAttribute("aria-labelledby")!);
        expect(label?.textContent).toBeTruthy();
      }
      expect(sectionKeys("connections")).toEqual(["connection:c1", "connection:c2"]);
    });

    it("lists the commands that can run before the ones that cannot", () => {
      const commands = Array.from(
        document.querySelectorAll(
          '[data-testid="command-palette-section-commands"] + [role="group"] [role="option"]'
        )
      );
      const firstDisabled = commands.findIndex((o) => o.getAttribute("aria-disabled") === "true");
      expect(firstDisabled).toBeGreaterThan(0);
      expect(
        commands.slice(firstDisabled).every((o) => o.getAttribute("aria-disabled") === "true")
      ).toBe(true);
    });

    it("shows what was picked lately first, once", async () => {
      typeInto("staging");
      keydown("Enter");
      setStore({ commandPaletteOpen: true });
      await flushAsync();
      expect(sectionLabels()[0]).toBe("Recent");
      expect(sectionKeys("recent")).toEqual(["connection:c2"]);
      expect(sectionKeys("connections")).toEqual(["connection:c1"]);
      // The first entry is the recent one.
      expect(activeLabel()).toBe("Staging Box");
    });

    it("puts connections and workspaces ahead of the long command list (#6676)", () => {
      setStore({
        workspaces: [{ id: "w1", name: "Daily", connectionCount: 1 }],
        automations: [automation("a1", "Deploy")],
      });
      expect(sectionLabels()).toEqual([
        "Connections",
        "Workspaces",
        "Automations",
        "Commands",
        "Services",
      ]);
      // The top of the list, and the first highlighted entry, is a connection.
      expect(activeLabel()).toBe("Production Server");
    });

    it("lists the service rows in their own part, not under Commands (#6676)", () => {
      const commands = sectionKeys("commands");
      const services = sectionKeys("services");
      expect(services.length).toBeGreaterThan(0);
      expect(services.every((k) => k?.startsWith("command:new-service-"))).toBe(true);
      expect(commands.some((k) => k?.includes("-service-"))).toBe(false);
    });

    it("drops the parts while searching, but for the settings (#6675)", () => {
      typeInto("prod");
      expect(sectionLabels().filter((label) => label !== "Settings")).toEqual([]);
      expect(
        document.querySelector('[role="listbox"] [role="group"]:not([aria-labelledby$="settings"])')
      ).toBeNull();
    });
  });

  it("ranks an entry that can run above an equally good one that cannot (#6676)", () => {
    // Every match starts a word with "panel"; only Maximize panel can run here.
    typeInto("panel");
    expect(activeLabel()).toBe("Maximize panel");
    const active = document.querySelector('[role="option"][aria-selected="true"]');
    expect(active?.getAttribute("aria-disabled")).toBeNull();
    keydown("Enter");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("names the shortcuts overlay once, without its key's parenthetical (#6478)", () => {
    typeInto("keyboard shortcuts");
    const labels = Array.from(document.querySelectorAll(".command-palette__label"), (el) =>
      el.textContent?.trim()
    ).filter((l) => l?.startsWith("Show keyboard shortcuts"));
    expect(labels).toEqual(["Show keyboard shortcuts"]);
  });

  it("runs an available context command on Enter and closes", () => {
    // Give the active panel a focused terminal so Find in terminal has a target.
    act(() => {
      const id = useAppStore
        .getState()
        .addTab("Shell", "local", undefined, { contentType: "terminal" });
      const panel = getAllLeaves(layoutState().rootPanel).find((p) =>
        p.tabs.some((t) => t.id === id)
      )!;
      useAppStore.getState().setActivePanel(panel.id);
      useAppStore.getState().setActiveTab(id, panel.id);
    });
    const toggleSpy = vi.spyOn(useAppStore.getState(), "toggleTerminalSearch");

    typeInto("find in terminal");
    expect(activeLabel()).toBe("Find in terminal");
    keydown("Enter");

    expect(toggleSpy).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  describe("Run automation on broadcast group (#3430)", () => {
    let harness: ReturnType<typeof installBroadcastHarness> | null = null;

    /** Seed the broadcast region + connected targets, then remount the palette. */
    async function setup(opts: {
      active: boolean;
      connected: string[];
      automations?: Automation[];
    }): Promise<ReturnType<typeof vi.fn>> {
      harness = installBroadcastHarness({
        active: opts.active,
        sourceTabId: opts.active ? "t1" : null,
        targetTabIds: opts.active ? ["t1", "t2", "t3"] : [],
      });
      await act(async () => {
        await ensureBroadcastSubscribed();
      });
      const runAutomation = vi.fn(() => Promise.resolve());
      setStore({
        runAutomation,
        getBroadcastTargetTabIds: () => [...opts.connected],
        ...automationLibraryState(
          opts.automations ?? [automation("wf-1", "Deploy"), automation("wf-2", "Health Check")]
        ),
      });
      act(() => {
        root.unmount();
      });
      root = createRoot(container);
      await render();
      return runAutomation;
    }

    function broadcastItem(): HTMLElement | null {
      return document.querySelector('[data-testid="command-palette-item-broadcast"]');
    }

    afterEach(() => {
      harness?.teardown();
      harness = null;
    });

    it("is hidden while broadcasting is off", async () => {
      await setup({ active: false, connected: [] });
      expect(broadcastItem()).toBeNull();
    });

    it("is listed and enabled while broadcasting with a connected terminal", async () => {
      await setup({ active: true, connected: ["t1", "t2"] });
      const item = broadcastItem();
      expect(item).not.toBeNull();
      expect(item?.getAttribute("aria-disabled")).toBeNull();
      expect(item?.textContent).toContain("Run automation on broadcast group");
      expect(item?.textContent).toContain("2 terminals");
    });

    it("is disabled and inert when the group has no connected terminals", async () => {
      const runAutomation = await setup({ active: true, connected: [] });
      typeInto("run automation on broadcast group");
      expect(activeLabel()).toContain("Run automation on broadcast group");
      expect(broadcastItem()?.getAttribute("aria-disabled")).toBe("true");
      keydown("Enter");
      // Still on the root list, palette open, nothing run.
      expect(document.querySelector('[data-testid="command-palette-picker"]')).toBeNull();
      expect(useAppStore.getState().commandPaletteOpen).toBe(true);
      expect(runAutomation).not.toHaveBeenCalled();
    });

    it("is disabled when there are no automations to run", async () => {
      await setup({ active: true, connected: ["t1"], automations: [] });
      expect(broadcastItem()?.getAttribute("aria-disabled")).toBe("true");
    });

    it("opens a automation picker listing every automation", async () => {
      await setup({ active: true, connected: ["t1", "t2"] });
      typeInto("run automation on broadcast group");
      keydown("Enter");
      expect(useAppStore.getState().commandPaletteOpen).toBe(true);
      expect(document.querySelector('[data-testid="command-palette-picker"]')).not.toBeNull();
      expect(getInput().value).toBe("");
      const labels = [...document.querySelectorAll(".command-palette__label")].map(
        (el) => el.textContent
      );
      expect(labels).toEqual(["Run Deploy", "Run Health Check"]);
    });

    it("runs the picked automation on the group's connected terminals and closes", async () => {
      const runAutomation = await setup({ active: true, connected: ["t1", "t3"] });
      typeInto("run automation on broadcast group");
      keydown("Enter");
      typeInto("health");
      expect(activeLabel()).toBe("Run Health Check");
      keydown("Enter");
      expect(runAutomation).toHaveBeenCalledWith("wf-2", {
        targetTabIds: ["t1", "t3"],
        origin: "palette",
      });
      expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    });

    it("Backspace on an empty picker query returns to the command list", async () => {
      const runAutomation = await setup({ active: true, connected: ["t1"] });
      typeInto("run automation on broadcast group");
      keydown("Enter");
      expect(document.querySelector('[data-testid="command-palette-picker"]')).not.toBeNull();
      keydown("Backspace");
      expect(document.querySelector('[data-testid="command-palette-picker"]')).toBeNull();
      expect(broadcastItem()).not.toBeNull();
      expect(runAutomation).not.toHaveBeenCalled();
    });
  });

  describe("WAI-ARIA combobox pattern (#4330 / A11Y2-004)", () => {
    function listbox(): HTMLElement {
      const el = document.querySelector<HTMLElement>('[role="listbox"]');
      if (!el) throw new Error("listbox not found");
      return el;
    }
    function selectedOption(): HTMLElement | null {
      return document.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
    }

    it("points aria-controls at the listbox and reports it expanded while results show", () => {
      const input = getInput();
      expect(input.getAttribute("role")).toBe("combobox");
      expect(input.getAttribute("aria-autocomplete")).toBe("list");
      expect(input.getAttribute("aria-controls")).toBe(listbox().id);
      expect(input.getAttribute("aria-expanded")).toBe("true");
    });

    it("reports collapsed (not a hard-coded true) when nothing matches", () => {
      typeInto("zzzznomatch");
      expect(getInput().getAttribute("aria-expanded")).toBe("false");
      expect(getInput().hasAttribute("aria-activedescendant")).toBe(false);
    });

    it("gives every option a unique, stable id", () => {
      const ids = Array.from(document.querySelectorAll('[role="option"]')).map((o) => o.id);
      expect(ids.every((id) => id.length > 0)).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("points aria-activedescendant at the highlighted option and follows the arrow keys", () => {
      const first = selectedOption();
      expect(first).not.toBeNull();
      expect(getInput().getAttribute("aria-activedescendant")).toBe(first!.id);

      keydown("ArrowDown");
      const second = selectedOption();
      expect(second).not.toBeNull();
      expect(second!.id).not.toBe(first!.id);
      expect(getInput().getAttribute("aria-activedescendant")).toBe(second!.id);

      keydown("ArrowUp");
      expect(getInput().getAttribute("aria-activedescendant")).toBe(first!.id);
    });
  });
});

describe("CommandPalette — icons, a counted result and the shortcut (#6158)", () => {
  const row = (key: string) =>
    document.querySelector<HTMLElement>(`[data-testid="command-palette-item-command:${key}"]`);

  it("shows each command with its own icon", () => {
    typeInto("show automations");
    const automations = row("show-view-automations")?.querySelector(".command-palette__icon svg");
    typeInto("new terminal");
    const terminal = row("new-terminal")?.querySelector(".command-palette__icon svg");
    expect(automations?.getAttribute("class")).toContain("lucide-zap");
    expect(terminal?.getAttribute("class")).not.toBe(automations?.getAttribute("class"));
  });

  it("finds New connection… and the gear menu's items", () => {
    typeInto("new connection");
    expect(activeLabel()).toBe("New connection…");
    typeInto("export diagnostics");
    expect(activeLabel()).toBe("Export diagnostics…");
  });

  it("says how many results there are, politely", () => {
    typeInto("show automations");
    const status = document.querySelector('[data-testid="command-palette-count"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toMatch(/^\d+ results?$/);
  });
});

describe("settings in the palette (#6675)", () => {
  const optionKeys = () =>
    Array.from(document.querySelectorAll('[role="option"]'), (el) =>
      el.getAttribute("data-testid")?.replace("command-palette-item-", "")
    );
  const row = (key: string) =>
    document.querySelector<HTMLElement>(`[data-testid="command-palette-item-${key}"]`);
  const empty = () => document.querySelector('[data-testid="command-palette-empty"]');
  const searchSettings = () =>
    document.querySelector<HTMLButtonElement>('[data-testid="command-palette-search-settings"]');

  it("finds a setting by its label, with its page, in a part of its own", () => {
    typeInto("scrollback");
    const setting = row("setting:scrollbackBuffer");
    expect(setting?.textContent).toContain("Scrollback buffer");
    expect(setting?.textContent).toContain("Terminal");
    expect(setting?.querySelector(".command-palette__type")?.textContent).toBe("Setting");
    expect(
      document.querySelector('[data-testid="command-palette-section-settings"]')
    ).not.toBeNull();
  });

  it("finds a setting by its keywords and description", () => {
    typeInto("pixels");
    expect(optionKeys()).toContain("setting:fontSize");
  });

  it("lists the settings after the commands and connections that match", () => {
    typeInto("theme");
    const keys = optionKeys();
    const firstSetting = keys.findIndex((k) => k?.startsWith("setting:"));
    expect(firstSetting).toBeGreaterThan(0);
    expect(keys.slice(firstSetting).every((k) => k?.startsWith("setting:"))).toBe(true);
    expect(keys).toContain("setting:theme");
  });

  it("does not list settings while nothing is typed", () => {
    expect(optionKeys().some((k) => k?.startsWith("setting:"))).toBe(false);
  });

  it("leaves out an experimental setting while experimental features are off", () => {
    typeInto("Remembered RDP certificates");
    expect(row("setting:rdpTrustedCertificates")).toBeNull();
  });

  it("opens Settings on the setting's page and closes", () => {
    typeInto("scrollback buffer");
    act(() => {
      row("setting:scrollbackBuffer")!.click();
    });
    const state = useAppStore.getState();
    expect(state.commandPaletteOpen).toBe(false);
    expect(state.pendingSettingsCategory).toBe("terminal");
    const tabs = getAllLeaves(layoutState().rootPanel).flatMap((leaf) => leaf.tabs);
    expect(tabs.some((tab) => tab.contentType === "settings")).toBe(true);
  });

  it("names what was searched when nothing matches, without the shortcut hint", () => {
    typeInto("zzzz-nothing-matches-this");
    expect(empty()?.textContent).toContain("Nothing matches “zzzz-nothing-matches-this”.");
    expect(empty()?.textContent).not.toContain("Open this list any time");
  });

  it("offers to search Settings for what found nothing", () => {
    typeInto("zzzz-nothing");
    expect(searchSettings()?.textContent).toBe("Search settings for “zzzz-nothing”");
    act(() => {
      searchSettings()!.click();
    });
    const state = useAppStore.getState();
    expect(state.commandPaletteOpen).toBe(false);
    expect(state.pendingSettingsSearch).toBe("zzzz-nothing");
  });

  it("searches Settings on Enter when nothing matches", () => {
    typeInto("  zzzz-nothing  ");
    keydown("Enter");
    const state = useAppStore.getState();
    expect(state.commandPaletteOpen).toBe(false);
    expect(state.pendingSettingsSearch).toBe("zzzz-nothing");
  });
});

describe("a new connection to a host that found nothing (#6685)", () => {
  const newConnection = () =>
    document.querySelector<HTMLButtonElement>('[data-testid="command-palette-new-connection"]');
  const editorTabs = () =>
    getAllLeaves(layoutState().rootPanel)
      .flatMap((leaf) => leaf.tabs)
      .filter((tab) => tab.contentType === "connection-editor");

  it("offers a new connection to a host name, before the settings search", () => {
    typeInto("db01.example.com");
    expect(newConnection()?.textContent).toBe("New connection to db01.example.com…");
    const buttons = Array.from(
      document.querySelectorAll('[data-testid="command-palette-empty"] button'),
      (b) => b.getAttribute("data-testid")
    );
    expect(buttons).toEqual(["command-palette-new-connection", "command-palette-search-settings"]);
  });

  it("opens the connection editor with the host filled in and closes", () => {
    typeInto("db01.example.com");
    act(() => {
      newConnection()!.click();
    });
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    const [tab] = editorTabs();
    expect(tab?.connectionEditorMeta).toMatchObject({
      connectionId: "new",
      prefill: { type: "ssh", config: { host: "db01.example.com" } },
    });
  });

  it("fills in the user and port when they were typed, on Enter", () => {
    typeInto("admin@10.0.0.5:2222");
    keydown("Enter");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    expect(useAppStore.getState().pendingSettingsSearch ?? null).toBeNull();
    expect(editorTabs()[0]?.connectionEditorMeta?.prefill).toEqual({
      type: "ssh",
      config: { host: "10.0.0.5", port: 2222, username: "admin" },
    });
  });

  it("does not offer a connection to a plain word", () => {
    typeInto("zzzz-nothing");
    expect(newConnection()).toBeNull();
    keydown("Enter");
    expect(useAppStore.getState().pendingSettingsSearch).toBe("zzzz-nothing");
    expect(editorTabs()).toHaveLength(0);
  });

  it("does not offer a connection while something matches", () => {
    typeInto("prod.example.com");
    expect(document.querySelector('[data-testid="command-palette-empty"]')).toBeNull();
    expect(newConnection()).toBeNull();
  });
});

describe("palette badges are sentence case (#6183, files-4)", () => {
  it("draws no all-caps badge", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "CommandPalette.css"),
      "utf8"
    );
    const rule = css.match(/\.command-palette__type\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).not.toMatch(/text-transform\s*:\s*uppercase/);
  });
});
