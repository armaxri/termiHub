/**
 * #8162: Network tools' sections fold like every view's. Quick actions and
 * Monitors each have the shared section header with the one chevron; a click
 * closes the section, and the choice is kept in the one sections store, so it
 * survives switching the view away and back. A search opens each closed
 * section it finds something in (#8342), as Automations opens its list.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { withTooltip } from "@/test/tooltip";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { useDeletedMonitors } from "./monitorDelete";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorReorder: vi.fn(() => Promise.resolve()),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/networkHistoryApi", () => ({
  listHttpMonitorChecks: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), fireAndForget: vi.fn() }));

const monitor = (id: string, name: string, url: string): HttpMonitorState =>
  ({
    config: { id, name, url, intervalMs: 30_000 },
    running: false,
    paused: false,
    lastResult: null,
  }) as unknown as HttpMonitorState;

const MONITORS = [
  monitor("api", "API health", "https://api.example.com/health"),
  monitor("shop", "Shop", "https://shop.example.org/"),
];

let container: HTMLDivElement;
let root: Root;
const flush = () => act(async () => void (await Promise.resolve()));
const el = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function render() {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(MONITORS);
  await act(async () => {
    root.render(withTooltip(<NetworkToolsSidebar />));
  });
  await flush();
}

function click(testId: string) {
  act(() => el(testId)!.click());
}

function type(value: string) {
  const input = el("network-tools-search") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const TOGGLES = [
  ["network-quick-actions-toggle", "network-quick-action-ping"],
  ["network-monitors-toggle", "monitor-row-api"],
] as const;

describe("NetworkToolsSidebar — sections fold like every view's (#8162)", () => {
  beforeEach(() => {
    useDeletedMonitors.setState({ ids: [] });
    useSidebarSections.setState({ choices: {} });
    useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: vi.fn() });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useSidebarSections.setState({ choices: {} });
    vi.clearAllMocks();
  });

  it.each(TOGGLES)("%s has the one chevron and folds its content", async (toggle, inside) => {
    await render();
    const button = el(toggle)!;
    expect(button.tagName).toBe("BUTTON");
    expect(el(`${toggle}-chevron`)).not.toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const content = document.getElementById(button.getAttribute("aria-controls")!);
    expect(content?.contains(el(inside))).toBe(true);

    click(toggle);
    expect(el(toggle)!.getAttribute("aria-expanded")).toBe("false");
    expect(el(inside)).toBeNull();

    click(toggle);
    expect(el(inside)).not.toBeNull();
  });

  it("keeps a section's state when the view is shown again", async () => {
    await render();
    click("network-quick-actions-toggle");
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    expect(el("network-quick-actions-toggle")!.getAttribute("aria-expanded")).toBe("false");
    expect(el("network-quick-action-ping")).toBeNull();
    expect(el("network-monitors-toggle")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("closed, Monitors says how many there are", async () => {
    await render();
    click("network-monitors-toggle");
    expect(el("network-monitors-header")!.textContent).toContain("Monitors (2)");
  });

  it("a search opens a closed Monitors to show its matches", async () => {
    await render();
    click("network-monitors-toggle");
    expect(el("monitor-row-shop")).toBeNull();
    type("shop");
    expect(el("network-monitors-toggle")!.getAttribute("aria-expanded")).toBe("true");
    expect(el("monitor-row-shop")).not.toBeNull();
    expect(el("monitor-row-api")).toBeNull();
  });

  it("a search opens a closed Quick actions to show its matching tools (#8342)", async () => {
    await render();
    click("network-quick-actions-toggle");
    expect(el("network-quick-action-dns-lookup")).toBeNull();
    type("dns");
    expect(el("network-quick-actions-toggle")!.getAttribute("aria-expanded")).toBe("true");
    expect(el("network-quick-action-dns-lookup")).not.toBeNull();
  });

  it("a search that finds no tool leaves a closed Quick actions closed", async () => {
    await render();
    click("network-quick-actions-toggle");
    type("shop");
    expect(el("network-quick-actions-toggle")!.getAttribute("aria-expanded")).toBe("false");
  });
});
