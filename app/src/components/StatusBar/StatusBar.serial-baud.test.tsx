/**
 * The serial chip's live baud rate switch (#6931): on a port that can switch
 * its rate in place the chip opens a menu of rates, a custom rate and "Save
 * to connection"; a port that cannot stays a plain chip.
 */
import { withTooltip } from "@/test/tooltip";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SavedConnection } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";

const api = vi.hoisted(() => ({
  getSerialLineState: vi.fn(),
  serialLineControl: vi.fn(),
  updateAgentDefinition: vi.fn(),
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  ...api,
}));

const saved = vi.hoisted(() => ({ connections: [] as SavedConnection[] }));
vi.mock("@/store/connectionsBridge", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/store/connectionsBridge")>();
  return {
    ...real,
    currentConnectionsView: () => ({ ...real.currentConnectionsView(), ...saved }),
  };
});

const agents = vi.hoisted(() => ({
  agentDefinitions: {} as Record<string, AgentDefinitionInfo[]>,
  mirrorAgentIntent: vi.fn(),
}));
vi.mock("@/store/agentsBridge", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/store/agentsBridge")>();
  return {
    ...real,
    currentAgentsView: () => ({
      ...real.currentAgentsView(),
      agentDefinitions: agents.agentDefinitions,
    }),
    mirrorAgentIntent: agents.mirrorAgentIntent,
  };
});

const toasts = vi.hoisted(() => ({ success: vi.fn(), failure: vi.fn() }));
vi.mock("@/components/ui", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/components/ui")>();
  return { ...real, toast: Object.assign(Object.create(real.toast), toasts) };
});

vi.mock("@/components/CredentialStoreIndicator", () => ({ CredentialStoreIndicator: () => null }));
vi.mock("./PortableBadge", () => ({ PortableBadge: () => null }));
vi.mock("./UpdateIndicator", () => ({ UpdateIndicator: () => null }));

import { useAppStore } from "@/store/appStore";
import { StatusBar } from "./StatusBar";
import { SerialBaudRateDialog } from "@/components/Terminal/SerialBaudRateDialog";
import { useSerialLineStore } from "@/services/serialLine";
import { useBaudRatePrompt } from "@/services/serialBaudRate";
import type { ConnectionConfig, TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { flushAsync } from "@/test/flushAsync";

const CONFIG: ConnectionConfig = {
  type: "serial",
  config: { port: "/dev/ttyUSB0", baudRate: "115200" },
};

function setActiveTab(agentHosted = false) {
  const leafId = layoutState().rootPanel.id;
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId: "s1",
    connectionId: agentHosted ? undefined : "c1",
    title: "board",
    connectionType: agentHosted ? "remote-session" : "serial",
    contentType: "terminal",
    config: agentHosted ? AGENT_TAB_CONFIG : CONFIG,
    panelId: leafId,
    isActive: true,
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

/** The agent definition an agent-hosted tab was opened from (#6945). */
const DEFINITION: AgentDefinitionInfo = {
  id: "def-1",
  name: "board",
  sessionType: "serial",
  config: { port: "/dev/ttyUSB0", baudRate: "115200" },
  persistent: false,
  folderId: null,
};

/** An agent-hosted tab's config, as opening {@link DEFINITION} builds it. */
const AGENT_TAB_CONFIG: ConnectionConfig = {
  type: "remote-session",
  config: {
    agentId: "agent-1",
    sessionType: "serial",
    ...DEFINITION.config,
    persistent: false,
    title: "board",
    definitionId: "def-1",
  },
};

const levels = (baudRate?: number) => ({
  dtr: true,
  rts: true,
  rtsFlowControlled: false,
  baudRate,
});

describe("StatusBar — serial baud rate switch (#6931)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const updateConnection = vi.fn(() => Promise.resolve("c1"));
  const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ updateConnection });
    useSerialLineStore.setState({ states: {} });
    useBaudRatePrompt.setState({ tab: null });
    agents.agentDefinitions = { "agent-1": [DEFINITION] };
    saved.connections = [
      { id: "c1", name: "board", config: CONFIG, folderId: null } as SavedConnection,
    ];
    setActiveTab();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    act(() =>
      root.render(
        withTooltip(
          <>
            <StatusBar />
            <SerialBaudRateDialog />
          </>
        )
      )
    );
    await flushAsync();
  }

  async function openChip() {
    const chip = q("status-bar-serial")!;
    act(() => {
      chip.focus();
      chip.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();
  }

  function click(el: HTMLElement) {
    act(() => {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
  }

  it("stays a plain chip when the port cannot switch its rate", async () => {
    api.getSerialLineState.mockResolvedValue(levels());
    await render();
    const chip = q("status-bar-serial")!;
    expect(chip.tagName).toBe("SPAN");
    expect(chip.textContent).toContain("ttyUSB0 · 115200 8N1");
  });

  it("lists the rates with the current one ticked, and switches the open port", async () => {
    api.getSerialLineState.mockResolvedValue(levels(115200));
    api.serialLineControl.mockResolvedValue(levels(921600));
    await render();
    expect(q("status-bar-serial")!.tagName).toBe("BUTTON");
    await openChip();

    expect(q("status-bar-serial-baud-115200")!.getAttribute("aria-checked")).toBe("true");
    expect(q("status-bar-serial-baud-74880")).not.toBeNull();
    expect(q("status-bar-serial-baud-1500000")).not.toBeNull();
    // Nothing differs from the saved rate yet.
    expect(q("status-bar-serial-baud-save")).toBeNull();

    click(q("status-bar-serial-baud-921600")!);
    await flushAsync();

    expect(api.serialLineControl).toHaveBeenCalledWith("s1", {
      kind: "setBaudRate",
      baudRate: 921600,
    });
    expect(q("status-bar-serial")!.textContent).toContain("ttyUSB0 · 921600 8N1");
  });

  it("offers to save a switched rate to the connection, and saves it", async () => {
    api.getSerialLineState.mockResolvedValue(levels(921600));
    await render();
    await openChip();

    const save = q("status-bar-serial-baud-save")!;
    expect(save.textContent).toContain("Save 921600 baud to the connection");
    click(save);
    await flushAsync();

    expect(updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "c1",
        config: { type: "serial", config: { port: "/dev/ttyUSB0", baudRate: "921600" } },
      })
    );
  });

  it("switches to a typed custom rate from the Custom rate… dialog", async () => {
    api.getSerialLineState.mockResolvedValue(levels(115200));
    api.serialLineControl.mockResolvedValue(levels(1843200));
    await render();
    await openChip();
    click(q("status-bar-serial-baud-custom")!);
    await flushAsync();

    const input = q("serial-baud-dialog-input") as HTMLInputElement;
    expect(input).not.toBeNull();
    expect((q("serial-baud-dialog-confirm") as HTMLButtonElement).disabled).toBe(true);
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "1843200");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    click(q("serial-baud-dialog-confirm")!);
    await flushAsync();

    expect(api.serialLineControl).toHaveBeenCalledWith("s1", {
      kind: "setBaudRate",
      baudRate: 1843200,
    });
    expect(useBaudRatePrompt.getState().tab).toBeNull();
  });

  describe("on an agent-hosted tab (#6945)", () => {
    beforeEach(() => setActiveTab(true));

    it("shows the chip and its menu, with no Save while the rate matches", async () => {
      api.getSerialLineState.mockResolvedValue(levels(115200));
      await render();
      const chip = q("status-bar-serial")!;
      expect(chip.tagName).toBe("BUTTON");
      expect(chip.textContent).toContain("ttyUSB0 · 115200 8N1");
      await openChip();

      expect(q("status-bar-serial-baud-115200")!.getAttribute("aria-checked")).toBe("true");
      expect(q("status-bar-serial-baud-save")).toBeNull();
    });

    it("saves a switched rate to the agent definition and refreshes the tree", async () => {
      api.getSerialLineState.mockResolvedValue(levels(921600));
      const updated = { ...DEFINITION, config: { ...DEFINITION.config, baudRate: "921600" } };
      api.updateAgentDefinition.mockResolvedValue(updated);
      await render();
      await openChip();

      const save = q("status-bar-serial-baud-save")!;
      expect(save.textContent).toContain("Save 921600 baud to the connection");
      click(save);
      await flushAsync();

      expect(api.updateAgentDefinition).toHaveBeenCalledWith("agent-1", {
        id: "def-1",
        config: { port: "/dev/ttyUSB0", baudRate: "921600" },
      });
      expect(agents.mirrorAgentIntent).toHaveBeenCalledWith("agent.updateDefinition", {
        id: "agent-1",
        definition: updated,
      });
      expect(toasts.success).toHaveBeenCalledWith("Saved 921600 baud to the connection");
      expect(updateConnection).not.toHaveBeenCalled();
    });

    it("reports a failed save with a failure toast", async () => {
      api.getSerialLineState.mockResolvedValue(levels(921600));
      const err = new Error("agent went away");
      api.updateAgentDefinition.mockRejectedValue(err);
      await render();
      await openChip();
      click(q("status-bar-serial-baud-save")!);
      await flushAsync();

      expect(toasts.failure).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Couldn't save 921600 baud to the connection",
          reason: err,
          retry: expect.any(Function),
        })
      );
      expect(toasts.success).not.toHaveBeenCalled();
      expect(agents.mirrorAgentIntent).not.toHaveBeenCalled();
    });

    it("offers no Save for an ad-hoc agent session without a definition", async () => {
      agents.agentDefinitions = {};
      api.getSerialLineState.mockResolvedValue(levels(921600));
      await render();
      await openChip();
      expect(q("status-bar-serial-baud-921600")).not.toBeNull();
      expect(q("status-bar-serial-baud-save")).toBeNull();
    });
  });
});
