/**
 * #9934: the HTTP monitor page is built on the service editors' shell
 * (`ServiceEditorShell`), not on a look-alike: its Save and start sits in the
 * pinned footer, with the shared status row above it; an open monitor is
 * headed by its name and state; Stop is a plain action like Pause, and
 * Delete… is the "…" menu's danger item.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList, networkHttpMonitorStart } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { withTooltip } from "@/test/tooltip";
import { openRowMenuByTestId, openMenuItem } from "@/test/monitorRowMenu";
import { expectOwnStatusRow } from "@/test/editorFootStatus";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { useDeletedMonitors } from "./monitorDelete";
import { useMonitorShowRequest } from "./monitorShowRequest";
import { useMonitorEditRequest } from "./monitorEditRequest";
import { NetworkToolTabContext } from "./networkToolTab";
import { useAppStore } from "@/store/appStore";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStart: vi.fn(() =>
    Promise.resolve({ monitorId: "mon-new", started: true, reason: null })
  ),
  networkHttpMonitorUpdate: vi.fn(() => Promise.resolve()),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/networkHistoryApi", () => ({
  listHttpMonitorChecks: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

function monitor(overrides: Partial<HttpMonitorState> = {}): HttpMonitorState {
  return {
    config: {
      id: "mon-1",
      url: "https://shop.example/health",
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
      name: "Shop",
    },
    running: true,
    paused: false,
    lastResult: null,
    ...overrides,
  } as HttpMonitorState;
}

let container: HTMLDivElement;
let root: Root;
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function flush() {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render(list: HttpMonitorState[] = [], open?: string) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(list);
  if (open) useMonitorShowRequest.getState().request(open);
  await act(async () => {
    root.render(withTooltip(<HttpMonitorPanel />));
  });
  await flush();
}

describe("HttpMonitorPanel — on the service editors' shell (#9934)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDeletedMonitors.setState({ ids: [] });
    useMonitorShowRequest.getState().clear();
    useMonitorEditRequest.getState().clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is the shared editor shell: the form scrolls, Save and start is in the pinned footer", async () => {
    await render();
    const page = q("http-monitor-page");
    expect(page?.classList.contains("service-editor")).toBe(true);
    const footer = q("http-monitor-page-actions");
    expect(footer?.contains(q("http-monitor-start"))).toBe(true);
    // The fields are in the scrolling part, the action is not.
    const form = q("http-monitor-page-form");
    expect(form?.contains(q("http-monitor-url"))).toBe(true);
    expect(form?.contains(q("http-monitor-start"))).toBe(false);
  });

  it("heads a new monitor's form with the shell's title, not a label on the first field", async () => {
    await render();
    const title = q("http-monitor-page-title");
    expect(title?.tagName).toBe("H2");
    expect(title?.textContent).toBe("New monitor");
    expect(q("http-monitor-page-subtitle")?.textContent).toBe("HTTP monitor");
    expect(q("http-monitor-form-title")).toBeNull();
  });

  it("a failed save says so in the footer's status row, beside the button to press again", async () => {
    vi.mocked(networkHttpMonitorStart).mockRejectedValueOnce(new Error("boom"));
    await render();
    await act(async () => {
      const url = q("http-monitor-url") as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(url, "https://shop.example/");
      url.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
    await act(async () => q("http-monitor-start")!.click());
    await flush();
    const note = q("http-monitor-page-note");
    expectOwnStatusRow(note, q("http-monitor-page-actions"));
    expect(note?.contains(q("http-monitor-error"))).toBe(true);
  });

  it("heads an open monitor with its name and its state, with no New monitor beside it", async () => {
    await render([monitor()], "mon-1");
    expect(q("http-monitor-page-title")?.textContent).toBe("Shop");
    const subtitle = q("http-monitor-page-subtitle");
    expect(subtitle?.textContent).toContain("HTTP monitor");
    expect(subtitle?.contains(q("http-monitor-state"))).toBe(true);
    expect(q("http-monitor-new")).toBeNull();
    // Nothing to save while only its checks show: no footer.
    expect(q("http-monitor-page-actions")).toBeNull();
  });

  it("says Stopped in the heading of a monitor the user stopped", async () => {
    await render([monitor({ running: false })], "mon-1");
    expect(q("http-monitor-page-subtitle")?.textContent).toContain("Stopped");
  });

  it("an open monitor's edit form keeps its name as the title and Cancel and Save in the footer", async () => {
    await render([monitor({ running: false })], "mon-1");
    await act(async () => q("http-monitor-edit")!.click());
    await flush();
    expect(q("http-monitor-page-title")?.textContent).toBe("Shop");
    const footer = q("http-monitor-page-actions");
    expect(footer?.contains(q("http-monitor-edit-cancel"))).toBe(true);
    expect(footer?.contains(q("http-monitor-save"))).toBe(true);
    expect(footer?.contains(q("http-monitor-start"))).toBe(true);
  });

  it("Stop is a plain action like Pause, never the danger button", async () => {
    await render([monitor()], "mon-1");
    const stop = q("http-monitor-stop")!;
    const pause = q("http-monitor-pause")!;
    expect(stop.className).not.toContain("danger");
    expect(stop.className).toBe(pause.className);
  });

  it("Delete… is the '…' menu's danger item, not a button on the header", async () => {
    await render([monitor()], "mon-1");
    expect(q("http-monitor-delete")).toBeNull();
    const more = q("http-monitor-more");
    expect(more?.getAttribute("aria-label")).toBe("More actions for Shop");
    await openRowMenuByTestId("http-monitor-more");
    const item = openMenuItem("http-monitor-delete");
    expect(item?.textContent).toContain("Delete…");
    expect(item?.className).toContain("danger");
  });

  it("names its tab after the open monitor, as a service editor's tab", async () => {
    const renameTab = vi.fn();
    const before = useAppStore.getState();
    useAppStore.setState({
      tabContent: { "tab-m": { title: "HTTP monitor" } } as never,
      renameTab,
    });
    try {
      vi.mocked(networkHttpMonitorList).mockResolvedValue([monitor()]);
      useMonitorShowRequest.getState().request("mon-1");
      await act(async () => {
        root.render(
          withTooltip(
            <NetworkToolTabContext.Provider value="tab-m">
              <HttpMonitorPanel />
            </NetworkToolTabContext.Provider>
          )
        );
      });
      await flush();
      expect(renameTab).toHaveBeenCalledWith("tab-m", "Shop");
    } finally {
      useAppStore.setState({ tabContent: before.tabContent, renameTab: before.renameTab });
    }
  });
});
