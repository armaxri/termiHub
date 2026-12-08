/**
 * The serial chip's live baud rate switch (#6931): on a port that can switch
 * its rate in place the chip opens a menu of rates, a custom rate and "Save
 * to connection"; a port that cannot stays a plain chip.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SavedConnection } from "@/types/connection";

const api = vi.hoisted(() => ({
  getSerialLineState: vi.fn(),
  serialLineControl: vi.fn(),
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

function setActiveTab() {
  const leafId = layoutState().rootPanel.id;
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId: "s1",
    connectionId: "c1",
    title: "board",
    connectionType: "serial",
    contentType: "terminal",
    config: CONFIG,
    panelId: leafId,
    isActive: true,
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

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
        <>
          <StatusBar />
          <SerialBaudRateDialog />
        </>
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
});
