/**
 * "Serial port not found" offers the ports detected now (#6932): the quick
 * picks show for a serial tab whose port is missing, direct or agent-hosted
 * (#6956), and for nothing else (another failure, another type).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { useAppStore } from "@/store/appStore";
import type { ConnectionErrorKind } from "@/utils/connectionErrorHints";
import { installSessionLifecycleHarness } from "@/test/sessionLifecycleRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";

vi.mock("./ConnectTypeIcon", () => ({ ConnectTypeIcon: () => null }));
// The network step's glyph comes from the shared tool-icon map (#8177),
// covered by networkToolIcon's own tests; stub it like the type glyph.
vi.mock("@/components/NetworkTools/networkToolIcon", () => ({ networkToolIcon: () => () => null }));
vi.mock("./SerialPortQuickPicks", () => ({
  SerialPortQuickPicks: (props: {
    configuredPort: string;
    connectionId?: string;
    agentId?: string;
  }) => (
    <div data-testid="picks-probe">
      {props.configuredPort}|{props.connectionId ?? "-"}|{props.agentId ?? "-"}
    </div>
  ),
}));

const TAB_ID = "tab-serial";
installSessionLifecycleHarness();

describe("TerminalConnectionOverlay — serial port quick picks (#6932)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState({ terminalSpawnErrors: {}, terminalSpawnErrorKinds: {} });
  });

  async function renderFailure(
    kind: ConnectionErrorKind,
    props: {
      sessionType?: string;
      viaAgent?: boolean;
      serialPort?: string;
      serialAgentId?: string;
    } = {}
  ): Promise<HTMLElement | null> {
    act(() => {
      useAppStore.setState({
        terminalSpawnErrors: { [TAB_ID]: "Serial port '/dev/ttyUSB0' not found" },
        terminalSpawnErrorKinds: { [TAB_ID]: kind },
      });
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId="panel-1"
          tabTitle="Board"
          isVisible={true}
          sessionType={props.sessionType ?? "serial"}
          viaAgent={props.viaAgent}
          serialPort={"serialPort" in props ? props.serialPort : "/dev/ttyUSB0"}
          serialAgentId={props.serialAgentId}
          connectionId="conn-1"
        />
      );
    });
    await flushAsync();
    return container.querySelector<HTMLElement>('[data-testid="picks-probe"]');
  }

  it("offers the detected ports when the configured port is missing", async () => {
    const probe = await renderFailure("not-found");
    expect(probe?.textContent).toBe("/dev/ttyUSB0|conn-1|-");
    expect(container.textContent).toContain("Serial port not found");
    // Edit connection and Retry stay available.
    expect(container.querySelector('[data-testid="terminal-connection-retry-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="terminal-connection-edit-btn"]')).not.toBeNull();
  });

  it("does not offer them for another failure of a serial port", async () => {
    expect(await renderFailure("permission")).toBeNull();
  });

  it("offers the agent host's ports for an agent-hosted serial session (#6956)", async () => {
    const probe = await renderFailure("not-found", { viaAgent: true, serialAgentId: "agent-1" });
    expect(probe?.textContent).toBe("/dev/ttyUSB0|conn-1|agent-1");
  });

  it("does not offer them for an agent-hosted session without its agent", async () => {
    expect(await renderFailure("not-found", { viaAgent: true })).toBeNull();
  });

  it("does not offer them without a configured port or for another type", async () => {
    expect(await renderFailure("not-found", { serialPort: undefined })).toBeNull();
    expect(await renderFailure("not-found", { sessionType: "docker" })).toBeNull();
  });
});
