/**
 * Tests for OpenPortsPanel after the Button-primitive migration: the Refresh
 * action is the shared Button, triggers the backend list call, disables while
 * running, and surfaces the error inline on failure.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkOpenPorts } from "@/services/networkApi";
import { useRunLocationStore } from "@/store/runLocationStore";
import { OpenPortsPanel } from "./OpenPortsPanel";

vi.mock("@/services/networkApi", () => ({
  networkOpenPorts: vi.fn(() => Promise.resolve({ ports: [], partial: null })),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("OpenPortsPanel — Button migration", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    useRunLocationStore.setState({ networkToolLocations: {} });
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders Refresh as a shared primary Button", async () => {
    await act(async () => {
      root.render(<OpenPortsPanel />);
    });
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="open-ports-refresh"]')!;
    expect(btn).not.toBeNull();
    expect(btn.classList.contains("ui-btn")).toBe(true);
    expect(btn.classList.contains("ui-btn--primary")).toBe(true);
  });

  it("lists open ports when Refresh is clicked", async () => {
    // The panel auto-loads on mount (#1359); Refresh re-fetches the same list.
    vi.mocked(networkOpenPorts).mockResolvedValue({
      ports: [{ protocol: "TCP", localAddr: "0.0.0.0:22", pid: 100, process: "sshd" }],
      partial: null,
    });
    await act(async () => {
      root.render(<OpenPortsPanel />);
    });
    await flush();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="open-ports-refresh"]')!.click();
    });
    await flush();

    // Once on mount (auto-load) plus once for the click.
    expect(networkOpenPorts).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("sshd");
  });

  it("breaks a local address only at dots and colons (#10078)", async () => {
    vi.mocked(networkOpenPorts).mockResolvedValue({
      ports: [{ protocol: "TCP", localAddr: "192.168.178.20:5432", pid: 1, process: "postgres" }],
      partial: null,
    });
    await act(async () => {
      root.render(<OpenPortsPanel />);
    });
    await flush();

    const addr = container.querySelectorAll<HTMLTableCellElement>(
      '[data-testid="open-ports-result-0"] td'
    )[1];
    expect(addr.querySelector(".network-panel__host")).not.toBeNull();
    expect(addr.querySelectorAll("wbr")).toHaveLength(4);
    expect(addr.textContent).toBe("192.168.178.20:5432");
  });

  it("shows the error inline when listing fails", async () => {
    vi.mocked(networkOpenPorts).mockRejectedValue(new Error("permission denied"));
    await act(async () => {
      root.render(<OpenPortsPanel />);
    });
    await flush();

    // The auto-load surfaces the failure without needing a manual Refresh.
    expect(container.textContent).toContain("permission denied");
  });

  it("explains a permission error and drops the Refresh placeholder (#6836)", async () => {
    vi.mocked(networkOpenPorts).mockRejectedValue(
      new Error("Permission denied reading the socket table")
    );
    await act(async () => {
      root.render(<OpenPortsPanel />);
    });
    await flush();

    // The copy matches the screen (#8338): no list, and it says none can be
    // listed rather than promise the user's own ports.
    expect(container.textContent).toContain("Listing ports on this computer needs more rights");
    expect(container.textContent).toContain("none can be listed");
    expect(container.textContent).not.toContain("own user's ports");
    expect(container.textContent).not.toMatch(/administrator/i);
    expect(container.querySelector(".ui-pane-notice--warning")).not.toBeNull();
    expect(container.querySelector("table")).toBeNull();
    expect(container.querySelector('[data-testid="open-ports-placeholder"]')).toBeNull();
    expect(container.textContent).not.toContain("Click “Refresh”");
  });

  it("drops an earlier list when a later listing is refused (#8338)", async () => {
    vi.mocked(networkOpenPorts)
      .mockResolvedValueOnce({
        ports: [{ protocol: "TCP", localAddr: "127.0.0.1:5432", pid: 1, process: "postgres" }],
        partial: null,
      })
      .mockRejectedValueOnce(new Error("Permission denied reading the socket table"));
    await act(async () => {
      root.render(<OpenPortsPanel />);
    });
    await flush();
    expect(container.textContent).toContain("postgres");
    const refresh = container.querySelector(
      '[data-testid="open-ports-refresh"]'
    ) as HTMLButtonElement;
    await act(async () => {
      refresh.click();
    });
    await flush();
    expect(container.textContent).toContain("none can be listed");
    expect(container.textContent).not.toContain("postgres");
  });

  it("names the agent's user when the listing ran on an agent (#8338)", async () => {
    useRunLocationStore.setState({
      networkToolLocations: { "open-ports": { kind: "agent", agentId: "a1" } },
    });
    vi.mocked(networkOpenPorts).mockRejectedValue({
      code: "permission_denied",
      message: "Permission denied",
      details: null,
    });
    await act(async () => {
      root.render(<OpenPortsPanel />);
    });
    await flush();
    expect(container.textContent).toContain("the agent's user");
    expect(container.textContent).not.toMatch(/termiHub|administrator/i);
  });

  it("shows the 'update the agent' message for an agent that is too old (#3731)", async () => {
    // A command error arrives as the structured IPC envelope, not an Error.
    vi.mocked(networkOpenPorts).mockRejectedValue({
      code: "agent_outdated",
      message: "This agent is too old to run network tools. Update the agent to use network tools.",
      details: null,
    });
    await act(async () => {
      root.render(<OpenPortsPanel />);
    });
    await flush();

    expect(container.textContent).toContain("Update the agent to use network tools");
    expect(container.textContent).not.toContain("[object Object]");
  });

  it("drops the stale list when Run on switches vantage", async () => {
    useRunLocationStore.setState({ networkToolLocations: {} });
    vi.mocked(networkOpenPorts).mockResolvedValue({
      ports: [{ protocol: "TCP", localAddr: "0.0.0.0:22", pid: 100, process: "sshd" }],
      partial: null,
    });
    await act(async () => {
      root.render(<OpenPortsPanel />);
    });
    await flush();
    expect(container.textContent).toContain("sshd");

    // Switching to an agent must not keep showing this computer's ports.
    act(() => {
      useRunLocationStore.getState().setNetworkToolLocation("open-ports", {
        kind: "agent",
        agentId: "a1",
      });
    });
    await flush();
    expect(container.textContent).not.toContain("sshd");
    expect(container.textContent).toContain("Click “Refresh” to list listening ports");
    // No automatic re-fetch (it could race the backend recording the choice).
    expect(networkOpenPorts).toHaveBeenCalledTimes(1);
  });
});
