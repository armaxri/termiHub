/**
 * A listing that could not see every port says so (#9211): the notice above
 * the table names what is missing and how to see it, the footer never counts
 * a partial list as complete, and a blank owner explains itself.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkOpenPorts } from "@/services/networkApi";
import { useRunLocationStore } from "@/store/runLocationStore";
import type { OpenPortsListing } from "@/types/network";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { OpenPortsPanel } from "./OpenPortsPanel";

vi.mock("@/services/networkApi", () => ({
  networkOpenPorts: vi.fn(() => Promise.resolve({ ports: [], partial: null })),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

const SSHD = { protocol: "TCP", localAddr: "0.0.0.0:22", pid: 100, process: "sshd" } as const;
const HIDDEN = { protocol: "TCP", localAddr: "0.0.0.0:5432", pid: null, process: null } as const;

async function renderWith(listing: OpenPortsListing) {
  vi.mocked(networkOpenPorts).mockResolvedValue(listing);
  await act(async () => {
    root.render(withTooltip(<OpenPortsPanel />));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

function notice(): HTMLElement | null {
  return container.querySelector('[data-testid="open-ports-partial"]');
}

function footer(): string {
  return container.querySelector('[data-testid="open-ports-footer"]')?.textContent ?? "";
}

describe("OpenPortsPanel — partial listing (#9211)", () => {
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

  it("shows no notice and a plain count for a complete list", async () => {
    await renderWith({ ports: [SSHD, SSHD], partial: null });
    expect(notice()).toBeNull();
    expect(footer()).toBe("2 listening ports");
    expect(container.querySelector('[data-testid="open-ports-hidden-owner"]')).toBeNull();
  });

  it("says only the user's own ports are listed, and how to see the rest", async () => {
    await renderWith({
      ports: [SSHD],
      partial: { reason: "ownPortsOnly", user: "arne", hiddenOwners: 0 },
    });
    const box = notice();
    expect(box).not.toBeNull();
    expect(box!.dataset.cause).toBe("ownPortsOnly");
    expect(box!.textContent).toContain("Only your user's ports are listed");
    expect(box!.textContent).toContain("administrator rights");
    expect(box!.textContent).toContain("run the tool from an agent");
    // Never advise running termiHub itself as administrator (#8338).
    expect(box!.textContent).not.toMatch(/termiHub/i);
    expect(footer()).toBe("1 listening port (only yours)");
  });

  it("names the agent's user when an agent's listing is partial", async () => {
    useRunLocationStore.setState({
      networkToolLocations: { "open-ports": { kind: "agent", agentId: "a1" } },
    });
    await renderWith({
      ports: [SSHD],
      partial: { reason: "ownPortsOnly", user: "deploy", hiddenOwners: 0 },
    });
    expect(notice()!.textContent).toContain("Only deploy's ports are listed");
    expect(notice()!.textContent).toContain("run the agent as a user");
    expect(footer()).toBe("1 listening port (only deploy's)");
  });

  it("explains other users' hidden processes and marks their blank cells", async () => {
    await renderWith({
      ports: [SSHD, HIDDEN, HIDDEN],
      partial: { reason: "otherUsersProcessesHidden", user: "arne", hiddenOwners: 2 },
    });
    expect(notice()!.textContent).toContain("Some processes are hidden");
    expect(notice()!.textContent).toContain("2 ports belong to other users");
    expect(footer()).toBe("3 listening ports (2 processes hidden)");
    // Each hidden row's PID and Process cell explains its "—".
    const blanks = container.querySelectorAll('[data-testid="open-ports-hidden-owner"]');
    expect(blanks).toHaveLength(4);
    expect(tooltipOf(blanks[0])).toBe(
      "Owned by another user; the process name needs administrator rights."
    );
  });

  it("keeps the scope note next to the filter note", async () => {
    await renderWith({
      ports: [SSHD, HIDDEN],
      partial: { reason: "ownPortsOnly", user: null, hiddenOwners: 0 },
    });
    const input = container.querySelector<HTMLInputElement>('[data-testid="open-ports-filter"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "sshd");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(footer()).toBe("1 listening port (only yours, filtered from 2)");
  });
});
