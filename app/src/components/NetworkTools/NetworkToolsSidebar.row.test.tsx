/**
 * The sidebar monitor rows are built on the shared tree row (#5193, #8114):
 * status dot + name + actions on the first line, actions
 * reachable from the keyboard. Since #5789 the row follows the list-row rule:
 * the name (the URL when unnamed), the description and a marker only when the
 * state needs attention; the URL, method, interval and latest reading are in
 * the tooltip (the row's accessible description).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  networkHttpMonitorList,
  networkHttpMonitorPause,
  networkHttpMonitorResume,
  networkHttpMonitorStop,
  networkHttpMonitorUpdate,
} from "@/services/networkApi";
import { expectOneRowMenu, keyDown, pressOnRow, renameField, typeIn } from "@/test/rowMenuContract";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { rowMark, rowTip } from "@/test/sharedRow";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  networkHttpMonitorUpdate: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const NOW = 1_700_000_000_000;

function monitor(id: string, overrides: Partial<HttpMonitorState> = {}): HttpMonitorState {
  return {
    config: {
      id,
      url: `https://${id}.example.com/health`,
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
    },
    running: true,
    paused: false,
    lastResult: { monitorId: id, statusCode: 200, latencyMs: 42, ok: true, timestampMs: NOW },
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;
const openTab = vi.fn();

async function render(monitors: HttpMonitorState[]) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(monitors);
  await act(async () => {
    root.render(withTooltip(<NetworkToolsSidebar />));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

const q = <T extends Element = HTMLElement>(sel: string) => container.querySelector<T>(sel);
/** The row's one hover action (#8114): its run control. */
const runLabel = (id: string) =>
  q(`[data-testid="monitor-item-${id}"] .connection-tree__connect`)?.getAttribute("aria-label");

describe("NetworkToolsSidebar — monitor rows on the shared tree row (#5193, #8114)", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    openTab.mockReset();
    useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: openTab });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    useAppStore.setState({ httpMonitors: [] });
  });

  it("one line: its icon, its name and its actions beside it; the reading in the tooltip", async () => {
    await render([monitor("up")]);
    const row = q('[data-testid="monitor-row-up"]')!;
    expect(row.getAttribute("role")).toBe("treeitem");
    expect(q('[data-testid="monitor-item-up"]')!.classList.contains("tree-list-row")).toBe(true);
    expect(q('[data-testid="monitor-url-up"]')?.textContent).toBe("up.example.com/health");
    // Up is the green running dot, as a running service (#9039); a machine is
    // named only in the tooltip, and only when it is not this computer.
    expect(rowMark("monitor-row-up")).toBe("Up");
    expect(q('[data-testid="monitor-machine-up"]')).toBeNull();
    expect(row.getAttribute("aria-label")).toBe("up.example.com/health, Up");
    const tip = rowTip("monitor-row-up").join("\n");
    expect(tip).toContain("GET every 30s · expects 200");
    expect(tip).toContain("Last check: 200 in 42 ms, just now");
  });

  it("shows a named monitor's name; its description and URL are its tooltip (#5789)", async () => {
    await render([
      monitor("shop", {
        config: {
          ...monitor("shop").config,
          name: "Shop front",
          description: "Landing page health",
        },
      }),
    ]);
    const row = q('[data-testid="monitor-row-shop"]')!;
    expect(q('[data-testid="monitor-url-shop"]')?.textContent).toBe("Shop front");
    // Its state first, as every row's (#8199), then its description.
    expect(rowTip("monitor-row-shop")[0]).toBe("Up");
    expect(rowTip("monitor-row-shop")[1]).toBe("Landing page health");
    expect(rowTip("monitor-row-shop").join("\n")).toContain("https://shop.example.com/health");
    expect(row.textContent).not.toContain("example.com");
    expect(row.textContent).not.toContain("42");
    expect(row.getAttribute("aria-label")).toBe("Shop front, Up");
  });

  it("says its description first in its tooltip, then its state (#6327)", async () => {
    await render([
      monitor("shop", {
        running: false,
        lastResult: { ...monitor("shop").lastResult!, ok: false },
        config: { ...monitor("shop").config, name: "Shop front", description: "Shop health" },
      }),
    ]);
    // The state first, once, then the description (#8199).
    const tip = rowTip("monitor-row-shop");
    expect(tip[0]).toMatch(/^Stopped, last check failed/);
    expect(tip[1]).toBe("Shop health");
    expect(tip.filter((line) => /last check failed/i.test(line))).toHaveLength(1);
  });

  it.each([
    ["paused", monitor("a", { paused: true }), "Paused"],
    [
      "stopped, last check failed",
      monitor("a", { running: false, lastResult: { ...monitor("a").lastResult!, ok: false } }),
      "Stopped, last check failed",
    ],
    ["checking", monitor("a", { lastResult: undefined }), "Checking"],
    ["down", monitor("a", { lastResult: { ...monitor("a").lastResult!, ok: false } }), "Down"],
    // On an agent, the states of a service (#6052).
    ["agent offline", monitor("a", { running: false, status: "notReachable" }), "Offline"],
    ["stopping", monitor("a", { running: false, status: "stopping" }), "Stopping"],
  ])("marks a %s monitor with one mark that says so", async (_name, m, label) => {
    await render([m]);
    expect(rowMark("monitor-row-a")).toMatch(new RegExp(`^${label}`));
    expect(container.querySelectorAll(".tree-row-mark")).toHaveLength(1);
    expect(q('[data-testid="monitor-row-a"]')!.getAttribute("aria-label")).toMatch(
      new RegExp(`, ${label}$`)
    );
  });

  it.each([
    ["agent offline", monitor("a", { running: false, status: "notReachable" }), "Offline"],
    ["paused", monitor("a", { paused: true }), "Paused"],
  ])("shows a %s monitor's mark as one word (#8146)", async (_name, m, word) => {
    await render([m]);
    expect(container.querySelector(".tree-row-mark")!.textContent).toBe(word);
  });

  it("shows no mark on a stopped monitor, as on a stopped service (#9039)", async () => {
    await render([monitor("a", { running: false })]);
    expect(container.querySelector(".tree-row-mark")).toBeNull();
    // Its name still says it, for a screen reader.
    expect(q('[data-testid="monitor-row-a"]')!.getAttribute("aria-label")).toMatch(/, Stopped$/);
  });

  // Delete is in the row's menu only (#6831); "…" opens it (#7908).
  it("offers Pause on a running monitor, Resume when paused, on hover", async () => {
    await render([monitor("run"), monitor("halt", { paused: true })]);
    expect(runLabel("run")).toBe("Pause monitor");
    expect(runLabel("halt")).toBe("Resume monitor");
  });

  it("keeps the row the tab stop: its hover action is the menu's too", async () => {
    await render([monitor("run")]);
    expect(q('[data-testid="monitor-row-run"]')!.tabIndex).toBe(0);
    expect(q<HTMLButtonElement>('[data-testid="monitor-pause-run"]')!.tabIndex).toBe(-1);
  });

  it("opens the monitor on a row click, but a row action does not open it", async () => {
    await render([monitor("run")]);
    act(() => q('[data-testid="monitor-row-run"]')!.click());
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(openTab).toHaveBeenCalledWith("http-monitor");

    await act(async () => {
      q<HTMLButtonElement>('[data-testid="monitor-pause-run"]')!.click();
    });
    expect(networkHttpMonitorPause).toHaveBeenCalledWith("run");
    expect(openTab).toHaveBeenCalledTimes(1);
  });

  it("marks a failed check as Down, with the error in the tooltip", async () => {
    await render([
      monitor("dn", {
        lastResult: { ...monitor("dn").lastResult!, ok: false, error: "connection refused" },
      }),
    ]);
    expect(rowMark("monitor-row-dn")).toMatch(/^Down/);
    // What the mark says, once (#8199).
    expect(rowTip("monitor-row-dn")[0]).toBe("Down: connection refused");
    expect(
      rowTip("monitor-row-dn")
        .join("\n")
        .match(/connection refused/g)
    ).toHaveLength(1);
  });

  describe("one row menu (#7908)", () => {
    const row = (id: string) => q<HTMLElement>(`[data-testid="monitor-row-${id}"]`)!;

    it("opens the same menu by right-click, … and Shift+F10, in the shared words", async () => {
      await render([monitor("run")]);
      const words = expectOneRowMenu(row("run")).map((e) =>
        e.replace(/(Enter|Space|F2|Delete)$/, "").replace(/(Ctrl|⌘|Cmd)\+Shift\+[↑↓]$/, "")
      );
      // Duplicate as in every saved-item list (#9686); Move up / down: the user's order (#7977).
      expect(words).toEqual([
        "Open",
        "Pause",
        "Stop",
        "---",
        "Edit…",
        "Rename",
        "Duplicate",
        "Move up",
        "Move down",
        "---",
        "Delete…",
      ]);
    });

    it("pauses with Space, its hover action, and shows the key on Pause (#9580)", async () => {
      await render([monitor("run")]);
      expect(row("run").getAttribute("aria-keyshortcuts")!.split(" ")).toContain("Space");
      pressOnRow(row("run"), " ");
      await act(async () => await Promise.resolve());
      expect(networkHttpMonitorPause).toHaveBeenCalledWith("run");
      expect(networkHttpMonitorStop).not.toHaveBeenCalled();
      // A held-down Space pauses it once; a modified Space is not the run key.
      keyDown(row("run"), " ", { repeat: true });
      keyDown(row("run"), " ", { ctrlKey: true });
      await act(async () => await Promise.resolve());
      expect(networkHttpMonitorPause).toHaveBeenCalledTimes(1);
      // The menu shows the key on the item Space does, and on no other.
      const entries = expectOneRowMenu(row("run"));
      expect(entries).toContain("PauseSpace");
      expect(entries).toContain("Stop");
    });

    it("resumes a paused monitor with Space (#9580)", async () => {
      await render([monitor("halt", { paused: true })]);
      pressOnRow(row("halt"), " ");
      await act(async () => await Promise.resolve());
      expect(networkHttpMonitorResume).toHaveBeenCalledWith("halt");
      expect(expectOneRowMenu(row("halt"))).toContain("ResumeSpace");
    });

    it("renames in place with F2, keeping its settings", async () => {
      const m = monitor("run");
      await render([m]);
      pressOnRow(row("run"), "F2");
      typeIn(renameField()!, "Health");
      keyDown(renameField()!, "Enter");
      await act(async () => await Promise.resolve());
      expect(networkHttpMonitorUpdate).toHaveBeenCalledWith(
        "run",
        m.config.url,
        m.config.intervalMs,
        m.config.method,
        m.config.expectedStatus,
        m.config.timeoutMs,
        m.config.host,
        m.config.allowPrivateNetwork,
        "Health",
        m.config.description
      );
    });

    it("deletes with the Delete key through the shared confirmation", async () => {
      await render([monitor("run")]);
      pressOnRow(row("run"), "Delete");
      expect(document.querySelector('[data-testid="confirm-delete-dialog"]')).not.toBeNull();
    });
  });
});
