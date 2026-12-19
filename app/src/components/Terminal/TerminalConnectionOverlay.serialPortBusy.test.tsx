/**
 * A busy serial port (#7109): the failure screen names the port, and when
 * another termiHub tab holds it, names that tab and offers Switch to tab as
 * the primary action.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { useAppStore } from "@/store/appStore";
import type { SerialPortHolder } from "@/utils/serialPortHolder";
import { installSessionLifecycleHarness } from "@/test/sessionLifecycleRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";

const holderState = vi.hoisted(() => ({
  holder: null as SerialPortHolder | null,
  switchTo: vi.fn(),
}));

vi.mock("./ConnectTypeIcon", () => ({ ConnectTypeIcon: () => null }));
// The network step's glyph comes from the shared tool-icon map (#8177),
// covered by networkToolIcon's own tests; stub it like the type glyph.
vi.mock("@/components/NetworkTools/networkToolIcon", () => ({ networkToolIcon: () => () => null }));
vi.mock("./SerialPortQuickPicks", () => ({ SerialPortQuickPicks: () => null }));
vi.mock("./useSerialPortHolder", () => ({
  useSerialPortHolder: (_tabId: string, active: boolean) => (active ? holderState.holder : null),
  useSwitchToHolderTab: () => holderState.switchTo,
}));

const TAB_ID = "tab-serial";
installSessionLifecycleHarness();

describe("TerminalConnectionOverlay — busy serial port (#7109)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    holderState.holder = null;
    holderState.switchTo.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState({ terminalSpawnErrors: {}, terminalSpawnErrorKinds: {} });
  });

  async function renderBusy(message: string): Promise<void> {
    act(() => {
      useAppStore.setState({
        terminalSpawnErrors: { [TAB_ID]: message },
        terminalSpawnErrorKinds: { [TAB_ID]: "busy" },
      });
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId="panel-1"
          tabTitle="Board"
          isVisible={true}
          sessionType="serial"
          serialPort="/dev/ttyUSB0"
        />
      );
    });
    await flushAsync();
  }

  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("heads a port another program holds with the port and names the program", async () => {
    await renderBusy("Serial port '/dev/ttyUSB0' is in use by screen (PID 4211)");
    expect(container.textContent).toContain("/dev/ttyUSB0 is in use");
    expect(container.textContent).toContain("Another program is using this port");
    expect(container.textContent).toContain("screen (PID 4211)");
    expect(byTestId("terminal-connection-switch-tab-btn")).toBeNull();
  });

  it("offers Switch to tab when another tab has the port open", async () => {
    holderState.holder = { tabId: "tab-other", title: "Bench console", panelId: "panel-2" };
    await renderBusy("The serial port is already open in “Bench console”");
    expect(container.textContent).toContain("Port already open in “Bench console”");
    const switchBtn = byTestId("terminal-connection-switch-tab-btn");
    expect(switchBtn).not.toBeNull();
    act(() => switchBtn!.click());
    expect(holderState.switchTo).toHaveBeenCalledWith(holderState.holder);
    // Retry stays, as a secondary action.
    expect(byTestId("terminal-connection-retry-btn")).not.toBeNull();
  });
});
