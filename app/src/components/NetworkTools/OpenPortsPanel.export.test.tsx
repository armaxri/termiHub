/**
 * Getting an Open ports listing out (#9808): Export and Copy beside Refresh
 * write the rows as filtered, and a row's menu offers Copy address, Copy row
 * and a port check of the port, like every other network tool's rows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { save } from "@tauri-apps/plugin-dialog";
import { saveExportFile } from "@/services/api";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

import { toast } from "@/components/ui";
import { networkOpenPorts } from "@/services/networkApi";
import { useAppStore } from "@/store/appStore";
import { useRunLocationStore } from "@/store/runLocationStore";
import { withTooltip } from "@/test/tooltip";
import { OpenPortsPanel } from "./OpenPortsPanel";

vi.mock("@/services/networkApi", () => ({
  networkOpenPorts: vi.fn(),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  saveExportFile: vi.fn(),
}));

const PORTS = [
  { protocol: "TCP" as const, localAddr: "0.0.0.0:22", pid: 412, process: "sshd" },
  { protocol: "TCP" as const, localAddr: "127.0.0.1:5432", pid: 1881, process: "postgres" },
  { protocol: "UDP" as const, localAddr: "0.0.0.0:68", pid: null, process: null },
];

let container: HTMLDivElement;
let root: Root;
const openTool = vi.fn();
const originalOpenTool = useAppStore.getState().openNetworkDiagnosticTab;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function click(testId: string) {
  await act(async () => {
    q(testId)!.click();
  });
  await flush();
}

async function selectItem(testId: string) {
  const item = q(testId)!;
  await act(async () => {
    item.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    item.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    item.click();
  });
  await flush();
}

function rightClick(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
    );
  });
}

async function renderListed(ports = PORTS) {
  vi.mocked(networkOpenPorts).mockResolvedValue({ ports, partial: null });
  await act(async () => {
    root.render(withTooltip(<OpenPortsPanel />));
  });
  await flush();
  await flush();
}

function setFilter(value: string) {
  const input = q("open-ports-filter") as HTMLInputElement;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("OpenPortsPanel — export, copy and row menu (#9808)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(writeText).mockResolvedValue(undefined);
    useAppStore.setState({ openNetworkDiagnosticTab: openTool });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useRunLocationStore.setState({ networkToolLocations: {} });
    useAppStore.setState({ openNetworkDiagnosticTab: originalOpenTool });
    vi.restoreAllMocks();
  });

  it("keeps Export and Copy disabled while the listing has no rows", async () => {
    await renderListed([]);
    expect((q("open-ports-export") as HTMLButtonElement).disabled).toBe(true);
    expect((q("open-ports-copy") as HTMLButtonElement).disabled).toBe(true);
  });

  it("puts Export and Copy before Refresh, like the other tools' run bars", async () => {
    await renderListed();
    const order = [...container.querySelectorAll("[data-testid^='open-ports-']")]
      .map((el) => el.getAttribute("data-testid"))
      .filter((t) => ["open-ports-export", "open-ports-copy", "open-ports-refresh"].includes(t!));
    expect(order).toEqual(["open-ports-export", "open-ports-copy", "open-ports-refresh"]);
  });

  it("exports the rows as filtered to CSV", async () => {
    vi.mocked(save).mockResolvedValue("/tmp/open-ports.csv");
    await renderListed();
    setFilter("postgres");

    await click("open-ports-export");

    expect(save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: "open-ports.csv" }));
    expect(saveExportFile).toHaveBeenCalledWith(
      "/tmp/open-ports.csv",
      "protocol,local_addr,pid,process\nTCP,127.0.0.1:5432,1881,postgres\n",
      { private: false, plainText: true }
    );
  });

  it("copies the place and the summary, then the filtered rows tab-separated", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => "id");
    await renderListed();
    setFilter("0.0.0.0");

    await click("open-ports-copy");

    expect(writeText).toHaveBeenCalledWith(
      [
        "Open ports on this computer",
        "2 listening ports (filtered from 3)",
        "",
        "protocol\tlocal addr\tpid\tprocess",
        "TCP\t0.0.0.0:22\t412\tsshd",
        "UDP\t0.0.0.0:68\t\t",
      ].join("\n")
    );
    expect(success).toHaveBeenCalledWith("Copied the results");
  });

  it("offers Copy address, Copy row and a port check in a row's menu", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => "id");
    await renderListed();

    rightClick(q("open-ports-result-1")!);
    const menu = q("row-menu-open-ports-result")!;
    const items = [...menu.querySelectorAll("[role='menuitem']")].map((i) => i.textContent);
    expect(items).toEqual(["Copy address", "Copy row", "Port check this port"]);

    await selectItem("row-copy-open-ports-result-address");
    expect(writeText).toHaveBeenCalledWith("127.0.0.1:5432");
    expect(success).toHaveBeenCalled();
  });

  it("opens a port check of the port on its loopback address", async () => {
    await renderListed();

    await click("row-actions-open-ports-result-0");
    await selectItem("row-action-open-ports-result-port-check");

    expect(openTool).toHaveBeenCalledWith("port-scanner", "127.0.0.1", undefined, "22");
  });

  it("runs the port check on the agent the ports were listed on", async () => {
    useRunLocationStore.setState({
      networkToolLocations: { "open-ports": { kind: "agent", agentId: "a1" } },
    });
    await renderListed();

    await click("row-actions-open-ports-result-1");
    await selectItem("row-action-open-ports-result-port-check");

    expect(openTool).toHaveBeenCalledWith("port-scanner", "127.0.0.1", undefined, "5432", {
      kind: "agent",
      agentId: "a1",
    });
  });

  it("offers only the copies on a UDP row", async () => {
    await renderListed();
    rightClick(q("open-ports-result-2")!);
    const items = [...q("row-menu-open-ports-result")!.querySelectorAll("[role='menuitem']")].map(
      (i) => i.textContent
    );
    expect(items).toEqual(["Copy address", "Copy row"]);
  });
});
