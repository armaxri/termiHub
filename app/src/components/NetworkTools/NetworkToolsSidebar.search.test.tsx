/**
 * #8161, #8342: Network tools has the one sidebar search, above everything it
 * filters. It always shows (the launchers are always there), finds launchers
 * by name and by the palette's other names, finds monitors by name and web
 * address, hides each section it filtered to zero and shows the shared
 * no-results state with Clear search only when nothing at all matches.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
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
  monitor("docs", "Docs site", "https://docs.example.com/"),
];

let container: HTMLDivElement;
let root: Root;
const flush = () => act(async () => void (await Promise.resolve()));
const el = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const rowOrder = () =>
  Array.from(container.querySelectorAll('[data-testid^="monitor-row-"]')).map((r) =>
    r.getAttribute("data-testid")!.replace(/^monitor-row-/, "")
  );

const launchers = () =>
  Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="network-quick-action-"]')).map(
    (b) => b.dataset.testid!.replace(/^network-quick-action-/, "")
  );

function type(value: string) {
  const input = el("network-tools-search") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function render(monitors: HttpMonitorState[]) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(monitors);
  await act(async () => {
    root.render(withTooltip(<NetworkToolsSidebar />));
  });
  await flush();
}

describe("NetworkToolsSidebar — the one sidebar search (#8161)", () => {
  beforeEach(() => {
    useDeletedMonitors.setState({ ids: [] });
    useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: vi.fn() });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the search between the toolbar and the first section", async () => {
    await render(MONITORS);
    const search = el("network-tools-search")!;
    expect(search.getAttribute("aria-label")).toBe("Search network tools");
    const toolbar = el("network-tools-toolbar")!;
    const firstSection = container.querySelector(".sidebar-section-header")!;
    expect(toolbar.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      search.compareDocumentPosition(firstSection) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("shows the search with no monitors too: it finds the tools", async () => {
    await render([]);
    expect(el("network-tools-search")).not.toBeNull();
    expect(el("network-monitors-empty")).not.toBeNull();
    type("trace");
    expect(launchers()).toEqual(["traceroute"]);
    // Monitors hides its "No monitors yet" while a search runs.
    expect(el("network-monitors-section")!.hidden).toBe(true);
    expect(el("network-tools-no-results")).toBeNull();
  });

  it("finds launchers by name and by their other names", async () => {
    await render(MONITORS);
    type("ping");
    expect(launchers()).toEqual(["ping", "ping-sweep"]);
    type("netstat");
    expect(launchers()).toEqual(["open-ports"]);
  });

  it("finds monitors by name and by web address, in the user's order", async () => {
    await render(MONITORS);
    type("shop");
    expect(rowOrder()).toEqual(["shop"]);
    // "example.com" is in two web addresses, not in any name.
    type("example.com");
    expect(rowOrder()).toEqual(["api", "docs"]);
  });

  it("says why and how many matched, over both sections (#8570)", async () => {
    await render(MONITORS);
    expect(el("network-tools-search-count")?.textContent).toBe("");
    // A launcher found by its other name shows that name under its label.
    type("netstat");
    expect(el("network-tools-search-count")?.textContent).toBe("1 match");
    const word = el("search-hit-network-quick-action-open-ports");
    expect(word?.textContent).toBe("netstat");
    expect(word?.querySelector("mark.search-match")?.textContent).toBe("netstat");
    // A monitor found by its web address shows the address, its match marked.
    type("example.com");
    expect(el("network-tools-search-count")?.textContent).toBe("2 matches");
    const url = el("search-hit-monitor-row-api");
    expect(url?.textContent).toBe("https://api.example.com/health");
    expect(url?.querySelector("mark.search-match")?.textContent).toBe("example.com");
    // A name match is highlighted in the name: no second line.
    type("shop");
    expect(el("search-hit-monitor-row-shop")).toBeNull();
  });

  it("hides Quick actions when only monitors match, and Monitors when only tools do", async () => {
    await render(MONITORS);
    type("shop");
    expect(el("network-quick-actions-section")!.hidden).toBe(true);
    expect(el("network-monitors-section")!.hidden).toBe(false);
    type("wake");
    expect(launchers()).toEqual(["wol"]);
    expect(el("network-quick-actions-section")!.hidden).toBe(false);
    expect(el("network-monitors-section")!.hidden).toBe(true);
    expect(el("network-tools-no-results")).toBeNull();
  });

  it("shows the shared no-results state, and Clear search brings the list back", async () => {
    await render(MONITORS);
    type("nothing-like-this");
    expect(rowOrder()).toEqual([]);
    expect(el("network-monitors-empty")).toBeNull();
    expect(launchers()).toEqual([]);
    expect(el("network-tools-no-results")!.textContent).toContain(
      "No network tools match “nothing-like-this”."
    );
    act(() => el("network-tools-clear-search")!.click());
    expect(launchers()).toContain("open-ports");
    expect(rowOrder()).toEqual(["api", "shop", "docs"]);
    expect((el("network-tools-search") as HTMLInputElement).value).toBe("");
  });
});
