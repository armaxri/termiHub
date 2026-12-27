/**
 * Wake-on-LAN's result after a send (#8818): Wake-on-LAN gets no reply, so the
 * result is neutral and never claims the device woke; a saved device with a
 * host offers "Ping <host>", which opens Ping prefilled with that host.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { ToastFailure } from "@/components/ui";
import { toast } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { withTooltip } from "@/test/tooltip";
import { networkWolDeviceSave, networkWolDevicesList } from "@/services/networkApi";
import { useAppStore } from "@/store/appStore";
import type { WolDevice } from "@/types/network";
import { rowTip } from "@/test/sharedRow";
import { WolPanel } from "./WolPanel";

vi.mock("@/services/networkApi", () => ({
  networkWolSend: vi.fn(() => Promise.resolve()),
  networkWolDevicesList: vi.fn(() => Promise.resolve([])),
  networkWolDeviceSave: vi.fn(() => Promise.resolve()),
  networkWolDeviceDelete: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      failure: (f: ToastFailure) => failureTo(toast.error, f),
    },
  };
});

const NAS: WolDevice = {
  id: "d1",
  name: "NAS",
  mac: "11:22:33:44:55:66",
  broadcast: "255.255.255.255",
  port: 9,
  host: "nas.local",
};
const PRINTER: WolDevice = {
  id: "d2",
  name: "Printer",
  mac: "AA:BB:CC:DD:EE:01",
  broadcast: "255.255.255.255",
  port: 9,
};

let container: HTMLDivElement;
let root: Root;
const openTool = vi.fn();
const originalOpenTool = useAppStore.getState().openNetworkDiagnosticTab;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function q<T extends Element = HTMLElement>(testId: string): T | null {
  return document.body.querySelector<T>(`[data-testid="${testId}"]`);
}

async function renderPanel(devices: WolDevice[] = []) {
  vi.mocked(networkWolDevicesList).mockResolvedValue(devices);
  await act(async () => {
    root.render(withTooltip(<WolPanel />));
  });
  await flush();
}

async function sendTo(mac: string) {
  await act(async () => setInputValue(q<HTMLInputElement>("wol-mac")!, mac));
  await flush();
  await act(async () => q<HTMLButtonElement>("wol-send")!.click());
  await flush();
}

describe("WolPanel — the result of a send (#8818)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ openNetworkDiagnosticTab: openTool });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState({ openNetworkDiagnosticTab: originalOpenTool });
    vi.clearAllMocks();
  });

  it("says the packet was sent and that no reply comes, in a neutral tone", async () => {
    await renderPanel();
    await sendTo("AA:BB:CC:DD:EE:FF");

    const sent = q("wol-sent")!;
    expect(sent.getAttribute("data-kind")).toBe("info");
    expect(sent.textContent).toBe(
      "Packet sent to AA:BB:CC:DD:EE:FF. Wake-on-LAN gets no reply, so the device may take a minute to start."
    );
    // No host is known for an unsaved MAC: no ping step.
    expect(q("wol-sent-ping")).toBeNull();
  });

  it("offers Ping <host> after sending to a saved device's MAC, and opens Ping prefilled", async () => {
    await renderPanel([NAS]);
    // Matched whatever the case or separator the MAC was typed with.
    await sendTo("11-22-33-44-55-66");

    const ping = q<HTMLButtonElement>("wol-sent-ping")!;
    expect(ping).not.toBeNull();
    expect(ping.textContent).toBe("Ping nas.local");
    await act(async () => ping.click());
    expect(openTool).toHaveBeenCalledWith("ping", "nas.local");
  });

  it("offers no ping step for a saved device without a host", async () => {
    await renderPanel([PRINTER]);
    await sendTo(PRINTER.mac);
    expect(q("wol-sent")).not.toBeNull();
    expect(q("wol-sent-ping")).toBeNull();
  });

  it("wakes a saved device with a neutral toast offering Ping <host>", async () => {
    await renderPanel([NAS]);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Wake NAS"]')!.click()
    );
    await flush();

    expect(toast.success).not.toHaveBeenCalled();
    const [message, opts] = vi.mocked(toast.info).mock.calls[0];
    expect(message).toBe("Packet sent to NAS");
    expect(opts?.description).toBe(
      "Wake-on-LAN gets no reply, so the device may take a minute to start."
    );
    expect(opts?.action?.label).toBe("Ping nas.local");
    await act(async () => opts?.action?.onClick());
    expect(openTool).toHaveBeenCalledWith("ping", "nas.local");
  });

  it("wakes a saved device without a host with no ping action", async () => {
    await renderPanel([PRINTER]);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Wake Printer"]')!.click()
    );
    await flush();

    const [message, opts] = vi.mocked(toast.info).mock.calls[0];
    expect(message).toBe("Packet sent to Printer");
    expect(opts?.action).toBeUndefined();
  });

  it("shows a saved device's host in its row's tooltip (#9686)", async () => {
    await renderPanel([NAS, PRINTER]);
    expect(rowTip("wol-device-row-d1")).toContain("Host nas.local");
    expect(rowTip("wol-device-row-d2").join("\n")).not.toContain("Host");
  });

  it("saves the optional host with the device, trimmed", async () => {
    await renderPanel();
    await act(async () => setInputValue(q<HTMLInputElement>("wol-mac")!, "AA:BB:CC:DD:EE:FF"));
    await flush();
    await act(async () => q<HTMLButtonElement>("wol-save-device")!.click());
    await flush();

    await act(async () => setInputValue(q<HTMLInputElement>("wol-save-name")!, "Desk PC"));
    await act(async () => setInputValue(q<HTMLInputElement>("wol-save-host")!, "  desk.lan  "));
    await flush();
    await act(async () => q<HTMLButtonElement>("confirm-dialog-confirm")!.click());
    await flush();

    expect(networkWolDeviceSave).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Desk PC", mac: "AA:BB:CC:DD:EE:FF", host: "desk.lan" })
    );
  });

  it("saves a device without a host when the field is left empty", async () => {
    await renderPanel();
    await act(async () => setInputValue(q<HTMLInputElement>("wol-mac")!, "AA:BB:CC:DD:EE:FF"));
    await flush();
    await act(async () => q<HTMLButtonElement>("wol-save-device")!.click());
    await flush();
    await act(async () => setInputValue(q<HTMLInputElement>("wol-save-name")!, "Desk PC"));
    await flush();
    await act(async () => q<HTMLButtonElement>("confirm-dialog-confirm")!.click());
    await flush();

    const saved = vi.mocked(networkWolDeviceSave).mock.calls[0][0];
    expect("host" in saved).toBe(false);
  });
});
