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
    ["dns-lookup", "lucide-globe"],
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
      "agent-error",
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
    for (const type of ["terminal", "file-browser", "remote-desktop"] as TabContentType[]) {
      expect(nonTerminalTabIcon(type)).toBeNull();
    }
  });
});
