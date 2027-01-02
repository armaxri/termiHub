/**
 * Command palette tests (#1484), entries: services, automations, workspaces and the sectioned
 * empty list.
 *
 * The connect flow itself is covered by useConnectSavedConnection's own tests;
 * here it is mocked so the palette's wiring is verified in isolation.
 */
import { describe, it, expect, vi } from "vitest";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { toast } from "@/components/ui";
import { useServicesView } from "@/components/ServicesSidebar/servicesView";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import { OPEN_RUN_AUTOMATION_EVENT } from "@/services/contextCommands";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import type { Automation } from "@/types/generated/Automation";
import {
  activeLabel,
  automation,
  keydown,
  setStore,
  setupCommandPalette,
  typeInto,
} from "@/test/commandPaletteHarness";

const { connectSpy } = vi.hoisted(() => ({
  connectSpy: vi.fn((_connection: unknown) => Promise.resolve()),
}));

vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: connectSpy }),
}));

setupCommandPalette();

describe("CommandPalette", () => {
  describe("services (#6028)", () => {
    /**
     * The highlighted row is `key`: it leads with the service's name and says
     * its action at its end, a search by the verb phrase found it (#8737).
     */
    const expectActive = (key: string, name: string, does: string) => {
      const row = document.querySelector('[role="option"][aria-selected="true"]');
      expect(row?.getAttribute("data-testid")).toBe(`command-palette-item-${key}`);
      expect(activeLabel()).toBe(name);
      expect(row?.querySelector(".command-palette__target")?.textContent).toBe(does);
    };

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
      expectActive("command:start-service-db", "Shop database", "Start");
      keydown("Enter");
      expect(startTunnel).toHaveBeenCalledWith("db");
      setStore({ commandPaletteOpen: true });
      typeInto("stop service: release");
      expectActive("command:stop-service-web", "Release builds", "Stop · 2 connected");
      keydown("Enter");
      await act(async () => Promise.resolve());
      expect(stopEmbeddedServer).toHaveBeenCalledWith("web");
      expect(error).toHaveBeenCalledWith("Couldn't stop “Release builds”", { description: "no" });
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
      // A failed one says Retry, as its row does (#8419).
      typeInto("retry service: release");
      expectActive("command:retry-service-web", "Release builds", "Retry");
      keydown("Enter");
      expect(startEmbeddedServer).toHaveBeenCalledWith("web");
      setStore({ commandPaletteOpen: true });
      typeInto("stop service: shop");
      expectActive("command:stop-service-db", "Shop database", "Stop");
      keydown("Enter");
      expect(stopTunnel).toHaveBeenCalledWith("db");
    });

    it("offers the row's fix for a taken port, and takes it as the row does (#8500)", async () => {
      const stats = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
      const startEmbeddedServer = vi.fn(() => Promise.resolve());
      const saveEmbeddedServer = vi.fn(() => Promise.resolve());
      setStore({
        startEmbeddedServer,
        saveEmbeddedServer,
        tunnels: [],
        tunnelStates: {},
        embeddedServers: [
          {
            id: "web",
            name: "Docs",
            serverType: "http",
            rootDirectory: "/srv",
            bindHost: "127.0.0.1",
            port: 8080,
            autoStart: false,
            readOnly: true,
          },
        ],
        embeddedServerStates: {
          web: {
            serverId: "web",
            status: "error",
            error: "Port 8080 is already in use",
            cause: "portInUse",
            stats,
          },
        },
      });
      typeInto("docs");
      expect(keys()).not.toContain("command:retry-service-web");
      typeInto("use 8081: docs");
      expectActive("command:fix-service-web", "Docs", "Use 8081");
      keydown("Enter");
      await act(async () => Promise.resolve());
      expect(saveEmbeddedServer).toHaveBeenCalledWith(expect.objectContaining({ port: 8081 }));
      await act(async () => Promise.resolve());
      expect(startEmbeddedServer).toHaveBeenCalledWith("web");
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

    it("offers a service's Copy address, Activity and Edit by its name (#8419)", () => {
      const stats = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
      const openServerEditorTab = vi.fn();
      setStore({
        openServerEditorTab,
        tunnels: [],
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
        embeddedServerStates: { web: { serverId: "web", status: "running", stats } },
      });
      typeInto("edit service: release");
      expectActive("command:edit-service-web", "Release builds", "Edit");
      keydown("Enter");
      expect(openServerEditorTab).toHaveBeenCalledWith("web");
    });

    describe("one row per service, like a connection (#10108)", () => {
      const stats = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
      const serviceKeys = () => keys().filter((key) => key?.includes("-service-"));
      const releaseBuilds = {
        id: "web",
        name: "Release builds",
        serverType: "http" as const,
        rootDirectory: "/srv",
        bindHost: "127.0.0.1",
        port: 8080,
        autoStart: false,
        readOnly: true,
      };
      const shopDatabase = {
        id: "db",
        name: "Shop database",
        sshConnectionId: "c",
        tunnelType: {
          type: "dynamic" as const,
          config: { localHost: "127.0.0.1", localPort: 1080 },
        },
        autoStart: false,
        reconnectOnDisconnect: true,
      };

      it("lists a running service once; Enter runs its lead step", async () => {
        const stopEmbeddedServer = vi.fn(() => Promise.resolve());
        setStore({
          stopEmbeddedServer,
          tunnels: [],
          tunnelStates: {},
          embeddedServers: [releaseBuilds],
          embeddedServerStates: { web: { serverId: "web", status: "running", stats } },
        });
        typeInto("release builds");
        expect(serviceKeys()).toEqual(["command:stop-service-web"]);
        expectActive("command:stop-service-web", "Release builds", "Stop");
        keydown("Enter");
        await act(async () => Promise.resolve());
        expect(stopEmbeddedServer).toHaveBeenCalledWith("web");
      });

      it("lists a stopped service once; Enter starts it", () => {
        const startTunnel = vi.fn(() => Promise.resolve());
        setStore({
          startTunnel,
          tunnels: [shopDatabase],
          tunnelStates: {},
          embeddedServers: [],
          embeddedServerStates: {},
        });
        typeInto("shop database");
        expect(serviceKeys()).toEqual(["command:start-service-db"]);
        keydown("Enter");
        expect(startTunnel).toHaveBeenCalledWith("db");
      });

      it("says Alt+Enter on its row and lists its other actions there", () => {
        const openServerEditorTab = vi.fn();
        const stopEmbeddedServer = vi.fn(() => Promise.resolve());
        setStore({
          openServerEditorTab,
          stopEmbeddedServer,
          tunnels: [],
          tunnelStates: {},
          embeddedServers: [releaseBuilds],
          embeddedServerStates: { web: { serverId: "web", status: "running", stats } },
        });
        typeInto("release builds");
        const hint = document.querySelector(
          '[data-testid="command-palette-another-command:stop-service-web"]'
        );
        expect(hint?.textContent).toContain("more actions");
        keydown("Enter", { altKey: true });
        expect(stopEmbeddedServer).not.toHaveBeenCalled();
        expect(useAppStore.getState().commandPaletteOpen).toBe(true);
        expect(serviceKeys()).toEqual([
          "command:copy-address-service-web",
          "command:activity-service-web",
          "command:edit-service-web",
        ]);
        typeInto("edit");
        keydown("Enter");
        expect(openServerEditorTab).toHaveBeenCalledWith("web");
      });

      it("opens its other actions on Alt+click too", () => {
        setStore({
          tunnels: [shopDatabase],
          tunnelStates: {},
          embeddedServers: [],
          embeddedServerStates: {},
        });
        typeInto("shop database");
        const row = document.querySelector(
          '[data-testid="command-palette-item-command:start-service-db"]'
        ) as HTMLElement;
        act(() => row.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true })));
        expect(serviceKeys()).toEqual(["command:activity-service-db", "command:edit-service-db"]);
      });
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

    it("leads with the name and ends with what Enter does, and where (#6700)", () => {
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

    it("says what is typed, whether triggers are off, and what cannot run", () => {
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
      expect(target("wf-1")).toBe("Run in prod-web · Triggers off");
      // Why it cannot run is in the reason slot, as every row says it (#9091).
      expect(target("new-1")).toBeUndefined();
      expect(row("new-1")?.querySelector(".command-palette__reason")?.textContent).toBe(
        "Blocked · needs a newer termiHub"
      );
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
      expect(row("stop-1")?.querySelector(".command-palette__reason")?.textContent).toBe(
        "Blocked · runs a deleted automation"
      );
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
      // Nothing is open, so there is nothing to choose from.
      expect(row("wf-1")?.querySelector(".command-palette__target")?.textContent).toBe(
        "Open a terminal first"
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

  it("asks to confirm a workspace launch that would end live sessions", () => {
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
    expect(useAppStore.getState().pendingWorkspaceLaunch).toMatchObject({
      id: "ws-1",
      loss: { liveCount: 1 },
    });
  });

  it("opens a workspace in a new window on Alt+Enter, keeping the open tabs (#9152)", () => {
    const launchWorkspace = vi.fn(() => Promise.resolve());
    const launchWorkspaceInNewWindow = vi.fn(() => Promise.resolve());
    setStore({
      launchWorkspace,
      launchWorkspaceInNewWindow,
      workspaces: [{ id: "ws-1", name: "Dev Layout", connectionCount: 2 }],
    });
    typeInto("dev layout");
    const item = document.querySelector('[data-testid="command-palette-item-workspace:ws-1"]');
    expect(item?.textContent).toContain("new window");
    keydown("Enter", { altKey: true });
    expect(launchWorkspaceInNewWindow).toHaveBeenCalledWith("ws-1");
    expect(launchWorkspace).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWorkspaceLaunch).toBeNull();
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

    it("lists only what can run; a search finds the rest with its reason (#8535)", () => {
      const options = Array.from(document.querySelectorAll('[role="option"]'));
      expect(options.length).toBeGreaterThan(0);
      expect(options.some((o) => o.getAttribute("aria-disabled") === "true")).toBe(false);
      expect(
        document.querySelector('[data-testid="command-palette-item-command:close-tab"]')
      ).toBeNull();
      typeInto("close tab");
      expect(
        document
          .querySelector('[data-testid="command-palette-item-command:close-tab"]')
          ?.getAttribute("aria-disabled")
      ).toBe("true");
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
      // "New service…", the ways to make one, then "Stop all services" (#8419, #8535).
      expect(services[0]).toBe("command:new-service");
      expect(services[services.length - 1]).toBe("command:stop-all-services");
      expect(services.slice(1, -1).every((k) => k?.startsWith("command:new-service-"))).toBe(true);
      expect(commands.some((k) => k?.includes("-service-"))).toBe(false);
    });

    it("drops the parts while searching, settings ranked in with the rest (#8536)", () => {
      typeInto("prod");
      expect(sectionLabels()).toEqual([]);
      expect(document.querySelector('[role="listbox"] [role="group"]')).toBeNull();
    });
  });
});
