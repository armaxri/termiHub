/**
 * Verifies the Network Tools sidebar buttons compose from the shared `Button`
 * primitive (issue #1109), replacing the bespoke `network-sidebar__*` buttons.
 *
 * Pins:
 *  - Quick-action rows are the shared tree row (#8145): its row class, density
 *    and indent, so they line up with the monitor rows; they keep their
 *    `data-testid` and still trigger their action.
 *  - "New monitor" is the shared toolbar's first action (#8145), never a row
 *    in the list; the empty Monitors section offers its own primary button.
 *  - The Refresh control is a labelled ghost `Button` (#6503); the Stop icon-only
 *    control is a ghost `Button` wrapped in a `Tooltip`. Both keep their
 *    `aria-label` with no bare `title` leak.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList, networkHttpMonitorStop } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { withTooltip } from "@/test/tooltip";
import { chooseInRowMore } from "@/test/sharedRow";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

function makeMonitor(id: string): HttpMonitorState {
  return {
    config: {
      id,
      url: "https://example.com",
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
    },
    running: true,
    paused: false,
  };
}

let container: HTMLDivElement;
let root: Root;
const openTab = vi.fn();

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("NetworkToolsSidebar — Button primitive migration (#1109)", () => {
  beforeEach(() => {
    openTab.mockReset();
    useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: openTab });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    useAppStore.setState({ httpMonitors: [] });
  });

  it("renders quick-action rows as the shared tree row at the tree's indent (#8145)", async () => {
    await act(async () => {
      root.render(withTooltip(<NetworkToolsSidebar />));
    });
    await flush();

    const ping = container.querySelector<HTMLButtonElement>(
      '[data-testid="network-quick-action-ping"]'
    );
    expect(ping).not.toBeNull();
    expect(ping?.classList.contains("ui-row")).toBe(true);
    expect(ping?.classList.contains("connection-tree__item")).toBe(true);
    expect(ping?.style.paddingLeft).toBe(`${treeRowPaddingLeft(0)}px`);
    // Its name stays whole: no middle cut splits it into pieces.
    expect(ping?.textContent).toBe("Ping host…");
    expect(ping?.querySelectorAll(".connection-tree__label *")).toHaveLength(0);
    // Not a tree item: a launcher joins no selection.
    expect(ping?.getAttribute("role")).toBeNull();
    // No leftover ghost-button row.
    expect(ping?.classList.contains("ui-btn")).toBe(false);
    const ports = container.querySelector<HTMLButtonElement>(
      '[data-testid="network-quick-action-open-ports"]'
    );
    expect(ports?.className).toBe(ping?.className);
    expect(ports?.style.paddingLeft).toBe(ping?.style.paddingLeft);
  });

  it("fires the quick-action handler on click", async () => {
    await act(async () => {
      root.render(withTooltip(<NetworkToolsSidebar />));
    });
    await flush();

    const ping = container.querySelector<HTMLButtonElement>(
      '[data-testid="network-quick-action-ping"]'
    )!;
    act(() => ping.click());
    expect(openTab).toHaveBeenCalledWith("ping");
  });

  it("offers New monitor as the empty Monitors section's one primary button (#6579)", async () => {
    await act(async () => {
      root.render(withTooltip(<NetworkToolsSidebar />));
    });
    await flush();

    const empty = container.querySelector('[data-testid="network-monitors-empty"]');
    expect(empty?.textContent).toContain("No monitors yet");
    const add = container.querySelector<HTMLButtonElement>(
      '[data-testid="network-monitors-empty-new"]'
    );
    expect(empty?.contains(add)).toBe(true);
    expect(add?.classList.contains("ui-btn--primary")).toBe(true);
    act(() => add!.click());
    expect(openTab).toHaveBeenCalledWith("http-monitor");
  });

  it("puts New monitor first in the shared toolbar, never as a list row (#8145)", async () => {
    vi.mocked(networkHttpMonitorList).mockResolvedValue([makeMonitor("mon-1")]);
    useAppStore.setState({ httpMonitors: [makeMonitor("mon-1")] });
    await act(async () => {
      root.render(withTooltip(<NetworkToolsSidebar />));
    });
    await flush();
    expect(container.querySelector('[data-testid="network-monitors-empty"]')).toBeNull();

    const sidebar = container.querySelector('[data-testid="network-tools-sidebar"]')!;
    const toolbar = container.querySelector('[data-testid="network-tools-toolbar"]');
    // The toolbar opens the view, before any section (docs/design-system.md).
    expect(sidebar.firstElementChild).toBe(toolbar);
    expect(toolbar?.classList.contains("sidebar-toolbar")).toBe(true);
    const adds = container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="network-new-monitor"]'
    );
    expect(adds).toHaveLength(1);
    const add = adds[0];
    expect(toolbar?.contains(add)).toBe(true);
    expect(toolbar?.querySelector("button")).toBe(add);
    expect(add.textContent).toContain("New monitor");
    // The Monitors section has no "New monitor" row of its own.
    const section = container.querySelector('[data-testid="network-monitors-section"]');
    expect(section?.textContent).not.toContain("New monitor");
    act(() => add.click());
    expect(openTab).toHaveBeenCalledWith("http-monitor");
  });

  it("renders the Refresh control as a labelled shared section action (#6503, #8145)", async () => {
    await act(async () => {
      root.render(withTooltip(<NetworkToolsSidebar />));
    });
    await flush();

    const refresh = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Refresh monitors"]'
    );
    expect(refresh).not.toBeNull();
    expect(refresh?.classList.contains("ui-btn--ghost")).toBe(true);
    // A visible label, not an icon the user has to hover to read.
    expect(refresh?.classList.contains("ui-btn--icon-only")).toBe(false);
    expect(refresh?.textContent).toBe("Refresh");
    // The tooltip must not leak into the accessible name as a bare title.
    expect(refresh?.getAttribute("title")).toBeNull();
    // The shared responsive section actions, as other section headers use.
    expect(refresh?.closest(".sidebar-section-header__toolbar")).not.toBeNull();
  });

  it("renders the monitor's hover action as a ghost icon Button; Stop is in its menu", async () => {
    vi.mocked(networkHttpMonitorList).mockResolvedValue([makeMonitor("mon-1")]);
    useAppStore.setState({ httpMonitors: [makeMonitor("mon-1")] });
    await act(async () => {
      root.render(withTooltip(<NetworkToolsSidebar />));
    });
    await flush();

    const pause = container.querySelector<HTMLButtonElement>('button[aria-label="Pause monitor"]');
    expect(pause).not.toBeNull();
    expect(pause?.classList.contains("ui-btn--ghost")).toBe(true);
    expect(pause?.classList.contains("ui-btn--icon-only")).toBe(true);
    expect(pause?.getAttribute("title")).toBeNull();

    await chooseInRowMore("monitor-more-mon-1", "monitor-menu-stop-mon-1");
    await flush();
    expect(networkHttpMonitorStop).toHaveBeenCalledWith("mon-1");
  });
});
