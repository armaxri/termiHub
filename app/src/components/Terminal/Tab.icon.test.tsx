/**
 * Non-terminal tab icon hook (#3693).
 *
 * A Settings tab dragged between panels must keep its gear icon (MT-UI-10). The
 * system harness checks that through `tab-icon-<tabId>`, whose lucide class names
 * the icon; this pins the test id and the class the harness reads.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Tab, nonTerminalTabIcon } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import { TerminalTab, type NetworkTool, type TabContentType } from "@/types/terminal";
import { NETWORK_TOOL_ICON } from "@/components/NetworkTools/networkToolIcon";
import { SERVICE_KIND_ICONS, type ServiceKindType } from "@/utils/serviceKindIcons";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";

// Stub the dnd-kit sortable wrapper so the Tab mounts without a DndContext.
vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

function settingsTab(): TerminalTab {
  return {
    id: "settings-1",
    sessionId: null,
    title: "Settings",
    connectionType: "local",
    contentType: "settings",
    config: { type: "local", config: { shell: "zsh" } },
    panelId: "panel-1",
    isActive: true,
  };
}

describe("Tab icon test id (#3693)", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("renders the Settings gear under tab-icon-<tabId>", () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => {
      root!.render(
        <TooltipProvider delayDuration={0}>
          <Tab tab={settingsTab()} onActivate={() => {}} onClose={() => {}} />
        </TooltipProvider>
      );
    });

    const icon = document.querySelector('[data-testid="tab-icon-settings-1"]');
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("class")).toContain("lucide-settings");
  });
});

function toolTab(tool: NetworkTool): TerminalTab {
  return {
    ...settingsTab(),
    id: `tool-${tool}`,
    title: tool,
    contentType: "network-diagnostic",
    networkDiagnosticMeta: { tool },
  };
}

describe("Tool tab icons (#6479)", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it.each([
    ["ping", "lucide-activity"],
    ["port-scanner", "lucide-scan-line"],
    ["dns-lookup", "lucide-signpost"],
    ["http-monitor", "lucide-heart-pulse"],
  ] as const)("a %s tab shows its tool icon, not the terminal icon", (tool, cls) => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => {
      root!.render(
        <TooltipProvider delayDuration={0}>
          <Tab tab={toolTab(tool)} onActivate={() => {}} onClose={() => {}} />
        </TooltipProvider>
      );
    });

    const icon = document.querySelector(`[data-testid="tab-icon-tool-${tool}"]`);
    expect(icon?.getAttribute("class")).toContain(cls);
    expect(document.querySelector(".lucide-square-terminal, .lucide-terminal")).toBeNull();
  });

  it("gives every network tool a distinct icon", () => {
    const icons = Object.values(NETWORK_TOOL_ICON);
    expect(new Set(icons).size).toBe(icons.length);
    for (const tool of Object.keys(NETWORK_TOOL_ICON) as NetworkTool[]) {
      expect(nonTerminalTabIcon("network-diagnostic", tool)).toBe(NETWORK_TOOL_ICON[tool]);
    }
  });

  it("leaves the connection icon only to tabs that own a connection", () => {
    // Every other content type names its own kind of page.
    const ownIcon: TabContentType[] = [
      "settings",
      "editor",
      "connection-editor",
      "log-viewer",
      "tunnel-editor",
      "server-editor",
      "workspace-editor",
      "network-diagnostic",
      "plugin-detail",
      "transfer-view",
    ];
    for (const type of ownIcon) expect(nonTerminalTabIcon(type)).not.toBeNull();
    // An unavailable agent's placeholder keeps its connection icon (#9386); a
    // deleted connection's draws the broken link.
    const connection: TabContentType[] = [
      "terminal",
      "file-browser",
      "remote-desktop",
      "agent-error",
    ];
    for (const type of connection) expect(nonTerminalTabIcon(type)).toBeNull();
    expect(nonTerminalTabIcon("agent-error", undefined, undefined, true)).not.toBeNull();
  });
});

describe("a service editor's tab draws its service's kind (#8198)", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    useAppStore.setState({ embeddedServers: [] });
  });

  it.each(Object.keys(SERVICE_KIND_ICONS) as ServiceKindType[])(
    "the %s kind's tab draws the glyph its row draws",
    (kind) => {
      const tunnel = kind === "local" || kind === "remote" || kind === "dynamic";
      const type: TabContentType = tunnel ? "tunnel-editor" : "server-editor";
      expect(nonTerminalTabIcon(type, undefined, kind)).toBe(SERVICE_KIND_ICONS[kind]);
    }
  );

  it("a tab whose kind is not known yet draws the service glyph", () => {
    expect(nonTerminalTabIcon("tunnel-editor")).toBe(MEANING_ICONS.service);
    expect(nonTerminalTabIcon("server-editor")).toBe(MEANING_ICONS.service);
  });

  it("a saved file server's tab reads its kind from the store", () => {
    const server: EmbeddedServerConfig = {
      id: "boot",
      name: "Switch firmware",
      serverType: "tftp",
      rootDirectory: "/srv",
      bindHost: "127.0.0.1",
      port: 6969,
      autoStart: false,
      readOnly: true,
    };
    useAppStore.setState({ embeddedServers: [server] });
    const tab: TerminalTab = {
      ...settingsTab(),
      id: "server-tab",
      title: server.name,
      contentType: "server-editor",
      serverEditorMeta: { serverId: "boot" },
    };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => {
      root!.render(
        <TooltipProvider delayDuration={0}>
          <Tab tab={tab} onActivate={() => {}} onClose={() => {}} />
        </TooltipProvider>
      );
    });
    const icon = document.querySelector('[data-testid="tab-icon-server-tab"]');
    expect(icon?.getAttribute("class")).toContain("lucide-hard-drive-download");
  });
});
