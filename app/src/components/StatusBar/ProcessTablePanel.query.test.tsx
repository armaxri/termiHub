/**
 * The process list asks the host for what the user sorted by and searched for
 * (#9208): sorting by MEM% shows the host's memory top-N (a low-CPU memory hog
 * included), the filter narrows the rows, a visible line states the cap, and
 * the rows hold still while the pointer is over them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ProcessTablePanel } from "./ProcessTablePanel";
import { processListCaption } from "./processListQuery";
import { TooltipProvider } from "@/components/ui/Tooltip";
import type { ProcessInfo, ProcessListQuery, ProcessListing } from "@/types/monitoring";

const listProcesses = vi.fn();
vi.mock("@/services/api", () => ({
  listProcesses: (...args: unknown[]) => listProcesses(...args),
  killProcess: vi.fn(),
}));
vi.mock("@/utils/platform", () => ({ getPlatform: () => "linux" }));
vi.mock("@/components/ui/Toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), failure: vi.fn(), info: vi.fn() },
}));

function proc(pid: number, name: string, cpu: number, mem: number): ProcessInfo {
  return { pid, name, user: "alice", cpuPercent: cpu, memoryPercent: mem, memoryKb: null };
}

function listing(
  processes: ProcessInfo[],
  rankedBy: ProcessListing["rankedBy"] = "cpu",
  queryApplied = true
): ProcessListing {
  return { processes, rankedBy, limit: 50, queryApplied, cpuIsAverage: false };
}

/** 50 busy, small workers: the host's CPU top-50. */
const CPU_TOP = Array.from({ length: 50 }, (_, i) => proc(1000 + i, `worker${i}`, 60 - i, 0.1));
/** The idle memory hog, outside the CPU top-50. */
const HOG = proc(4242, "leaky-java", 0, 61.5);

/** A host that ranks by the requested key before it caps, and filters. */
function fakeHost(query: ProcessListQuery = { sortBy: "cpu" }): ProcessListing {
  const all = [...CPU_TOP, HOG];
  const needle = query.filter?.toLowerCase();
  const matching = needle ? all.filter((p) => p.name.toLowerCase().includes(needle)) : all;
  const key = (p: ProcessInfo) => (query.sortBy === "memory" ? p.memoryPercent : p.cpuPercent);
  return listing([...matching].sort((a, b) => key(b) - key(a)).slice(0, 50), query.sortBy);
}

let container: HTMLDivElement;
let root: Root;

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const rowPids = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="process-row-"]')).map((r) =>
    Number(r.dataset.testid?.replace("process-row-", ""))
  );

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <ProcessTablePanel
          open
          host="db"
          sessionId="sess-1"
          connectionType="ssh"
          onOpenChange={() => {}}
        />
      </TooltipProvider>
    );
  });
  await flush();
}

async function click(id: string) {
  await act(async () => {
    byTestId(id)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
}

async function typeFilter(text: string) {
  const input = byTestId("process-filter") as HTMLInputElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

describe("ProcessTablePanel — host query, filter, cap, held order (#9208)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    listProcesses.mockReset();
    listProcesses.mockImplementation((_id: string, query?: ProcessListQuery) =>
      Promise.resolve(fakeHost(query))
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("shows a memory-heavy, low-CPU process when sorted by MEM%", async () => {
    await render();
    expect(byTestId("process-row-4242")).toBeNull();

    await click("process-sort-mem");

    expect(listProcesses).toHaveBeenLastCalledWith("sess-1", { sortBy: "memory" });
    expect(byTestId("process-row-4242")).not.toBeNull();
    expect(rowPids()[0]).toBe(4242);
  });

  it("narrows the rows with the filter and asks the host for matches", async () => {
    await render();
    expect(rowPids()).toHaveLength(50);

    await typeFilter("worker1");
    // Narrowed on screen at once…
    expect(rowPids().every((pid) => pid === 1001 || (pid >= 1010 && pid <= 1019))).toBe(true);
    expect(rowPids()).toHaveLength(11);

    // …and the host is asked for every match once typing settles.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await flush();
    expect(listProcesses).toHaveBeenLastCalledWith("sess-1", { sortBy: "cpu", filter: "worker1" });

    // A match outside the CPU top-50 is found by the host.
    await typeFilter("leaky");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await flush();
    expect(rowPids()).toEqual([4242]);
  });

  it("keeps the filter box when nothing matches", async () => {
    await render();
    await typeFilter("nothing-like-this");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await flush();
    expect(byTestId("process-table-no-match")).not.toBeNull();
    expect(byTestId("process-filter")).not.toBeNull();
    expect(byTestId("monitoring-processes-empty")).toBeNull();
  });

  it("states the cap and the ranking in visible text", async () => {
    await render();
    expect(byTestId("process-table-caption")?.textContent).toBe("Top 50 processes by CPU.");
    await click("process-sort-mem");
    expect(byTestId("process-table-caption")?.textContent).toBe("Top 50 processes by memory.");
  });

  it("states the per-core scale when a process passes 100% (#9339)", async () => {
    listProcesses.mockResolvedValue(listing([proc(7, "make", 380, 1), proc(8, "sh", 2, 1)]));
    await render();
    expect(byTestId("process-table-cpu-note")?.textContent).toBe(
      "CPU% is per core, so it can pass 100% on multi-core hosts."
    );
  });

  it("shows no scale note while every process is under 100%", async () => {
    await render();
    expect(byTestId("process-table-cpu-note")).toBeNull();
  });

  it("marks a host that can only report CPU averages (#9339)", async () => {
    listProcesses.mockResolvedValue({ ...listing([proc(7, "sshd", 3, 1)]), cpuIsAverage: true });
    await render();
    expect(byTestId("process-sort-cpu")?.textContent).toContain("CPU% (avg)");
    expect(byTestId("process-table-cpu-note")?.textContent).toBe(
      "This host can't measure current use, so CPU% is an average over each process's run time."
    );
  });

  it("does not re-sort while the pointer is over the rows, and re-sorts on leave", async () => {
    const small = [proc(1, "a", 30, 1), proc(2, "b", 20, 1), proc(3, "c", 10, 1)];
    listProcesses.mockResolvedValue(listing(small));
    await render();
    expect(rowPids()).toEqual([1, 2, 3]);

    const body = byTestId("process-table-body")!;
    await act(async () => {
      body.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, relatedTarget: document.body })
      );
    });
    await flush();

    // The next refresh reverses the CPU ranking.
    listProcesses.mockResolvedValue(
      listing([proc(3, "c", 90, 1), proc(2, "b", 50, 1), proc(1, "a", 5, 1)])
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await flush();

    // Same order, fresh values.
    expect(rowPids()).toEqual([1, 2, 3]);
    expect(byTestId("process-row-3")?.textContent).toContain("90.0");

    await act(async () => {
      body.dispatchEvent(
        new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body })
      );
    });
    await flush();
    expect(rowPids()).toEqual([3, 2, 1]);
  });

  it("holds the order while a row has focus", async () => {
    const small = [proc(1, "a", 30, 1), proc(2, "b", 20, 1)];
    listProcesses.mockResolvedValue(listing(small));
    await render();
    await act(async () => {
      (byTestId("process-kill-2") as HTMLButtonElement).focus();
    });
    listProcesses.mockResolvedValue(listing([proc(2, "b", 90, 1), proc(1, "a", 5, 1)]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await flush();
    expect(rowPids()).toEqual([1, 2]);
  });
});

describe("processListCaption", () => {
  const full = listing(CPU_TOP);
  it("says the top-N and the ranking when the cap was reached", () => {
    expect(processListCaption(full, 50, "cpu", "")).toBe("Top 50 processes by CPU.");
    expect(processListCaption(listing(CPU_TOP, "memory"), 50, "memory", "node")).toBe(
      "50 matches, top 50 by memory."
    );
  });
  it("says every process, or the match count, below the cap", () => {
    expect(processListCaption(listing([HOG]), 1, "cpu", "")).toBe("All 1 processes.");
    expect(processListCaption(listing([HOG]), 1, "cpu", "leaky")).toBe("1 match.");
  });
  it("tells the user to update an agent that cannot apply the query", () => {
    expect(processListCaption(listing(CPU_TOP, "cpu", false), 50, "memory", "")).toBe(
      "Top 50 by CPU. Update this host's agent to rank by memory."
    );
    expect(processListCaption(listing(CPU_TOP, "cpu", false), 3, "cpu", "node")).toBe(
      "Top 50 by CPU, 3 matches. Update this host's agent to search every process."
    );
  });
});
