import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { AccessLogEntry, ServerActivity } from "@/types/embeddedServer";

const getActivity = vi.fn();
const clearActivity = vi.fn();
const toastSuccess = vi.fn();
const toastInfo = vi.fn();
const writeText = vi.fn(() => Promise.resolve());

vi.mock("@/services/embeddedServerApi", () => ({
  getEmbeddedServerActivity: (...args: unknown[]) => getActivity(...args),
  clearEmbeddedServerActivity: (...args: unknown[]) => clearActivity(...args),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: (...args: unknown[]) => writeText(...(args as [])),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      error: vi.fn(),
      success: (...args: unknown[]) => toastSuccess(...args),
      info: (...args: unknown[]) => toastInfo(...args),
      failure: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

import {
  ServerAccessLog,
  entryMatches,
  entryToTsv,
  hostAgentFor,
  type ActivityHostAgent,
} from "./ServerAccessLog";
import { TooltipProvider } from "@/components/ui";
import type { RemoteAgentDefinition } from "@/types/connection";
import { THIS_COMPUTER } from "@/utils/runLocation";
import { UNDO_WINDOW_MS } from "@/utils/undoableDelete";

let container: HTMLDivElement;
let root: Root;

const entries: AccessLogEntry[] = [
  {
    seq: 1,
    timestamp: "2026-09-26T10:00:00.000Z",
    client: "10.0.0.5",
    method: "RRQ",
    path: "firmware.bin",
    status: "ok",
    success: true,
    bytes: 2048,
    durationMs: 12,
  },
  {
    seq: 2,
    timestamp: "2026-09-26T10:00:01.000Z",
    client: "10.0.0.6",
    user: "alice",
    method: "LOGIN",
    status: "denied",
    success: false,
    bytes: 0,
    detail: "bad username or password",
  },
];

function activity(overrides: Partial<ServerActivity> = {}): ServerActivity {
  return {
    entries,
    latestSeq: 2,
    epoch: 0,
    dropped: 3,
    capacity: 1000,
    stats: {
      activeConnections: 1,
      totalConnections: 4,
      bytesSent: 2048,
      bytesReceived: 0,
      totalRequests: 5,
      errors: 1,
      topPaths: [{ key: "firmware.bin", count: 4 }],
      topClients: [{ key: "10.0.0.5", count: 4 }],
      currentTransfers: [
        {
          id: 1,
          method: "WRQ",
          client: "10.0.0.7",
          path: "up.bin",
          bytes: 512,
          startedAt: "2026-09-26T10:00:02.000Z",
        },
      ],
    },
    ...overrides,
  };
}

async function renderPanel(live = false, hostAgent?: ActivityHostAgent) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ServerAccessLog serverId="srv-1" live={live} hostAgent={hostAgent} />
      </TooltipProvider>
    );
  });
}

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

describe("ServerAccessLog", () => {
  beforeEach(() => {
    getActivity.mockReset();
    clearActivity.mockReset();
    toastSuccess.mockReset();
    toastInfo.mockReset();
    writeText.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders detailed stats, transfers, top lists and the log newest-first", async () => {
    getActivity.mockResolvedValue(activity());
    await renderPanel();

    expect(getActivity).toHaveBeenCalledWith("srv-1", 0);
    expect(q("server-activity-stat-requests")?.textContent).toBe("5");
    expect(q("server-activity-stat-errors")?.textContent).toBe("1");
    expect(q("server-activity-stat-dropped")?.textContent).toBe("3");
    expect(q("server-activity-transfers-srv-1")?.textContent).toContain("up.bin");
    expect(container.textContent).toContain("Top paths");
    expect(container.textContent).toContain("Top clients");

    const rows = container.querySelectorAll("[data-testid^='server-activity-row-']");
    expect(rows).toHaveLength(2);
    // Newest first.
    expect(rows[0].getAttribute("data-testid")).toBe("server-activity-row-2");
    expect(rows[0].className).toContain("server-activity__row--error");
    expect(rows[1].textContent).toContain("firmware.bin");
    expect(rows[1].textContent).toContain("10.0.0.5");
  });

  it("filters the log", async () => {
    getActivity.mockResolvedValue(activity());
    await renderPanel();

    const input = q("server-activity-filter-srv-1") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "denied");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const rows = container.querySelectorAll("[data-testid^='server-activity-row-']");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("LOGIN");
  });

  /** The Undo of the last undo toast. */
  function undoOfLastToast(): () => void {
    const calls = toastInfo.mock.calls;
    const opts = calls[calls.length - 1][1] as { action: { onClick: () => void } };
    return opts.action.onClick;
  }

  async function clickClear() {
    await act(async () => {
      q("server-activity-clear-srv-1")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true })
      );
    });
  }

  it("clears the log with Undo, and through the backend once the Undo window ends (#9822)", async () => {
    vi.useFakeTimers();
    try {
      getActivity.mockResolvedValueOnce(activity());
      getActivity.mockResolvedValue(activity({ entries: [], epoch: 1, dropped: 0 }));
      clearActivity.mockResolvedValue(undefined);
      await renderPanel();

      await clickClear();

      // The rows go at once; the backend is not cleared yet.
      expect(container.querySelectorAll("[data-testid^='server-activity-row-']")).toHaveLength(0);
      expect(q("server-activity-empty-srv-1")?.textContent).toBe("No requests yet");
      expect(clearActivity).not.toHaveBeenCalled();
      expect(toastInfo).toHaveBeenCalledWith(
        "Requests cleared",
        expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })
      );

      await act(async () => {
        vi.advanceTimersByTime(UNDO_WINDOW_MS);
      });
      expect(clearActivity).toHaveBeenCalledWith("srv-1", 2);
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(q("server-activity-empty-srv-1")?.textContent).toBe("No requests yet");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a request that arrives during the Undo window once the log is cleared (#9830)", async () => {
    vi.useFakeTimers();
    try {
      const late: AccessLogEntry = {
        ...entries[0],
        seq: 3,
        path: "late.bin",
        timestamp: "2026-09-26T10:00:05.000Z",
      };
      // A backend that keeps its log and clears it only up to the seq it is given.
      let log = [...entries];
      let epoch = 0;
      getActivity.mockImplementation((_id: string, since: number) =>
        Promise.resolve(
          activity({
            entries: log.filter((e) => e.seq > since),
            latestSeq: Math.max(0, ...log.map((e) => e.seq)),
            epoch,
          })
        )
      );
      clearActivity.mockImplementation((_id: string, upToSeq?: number) => {
        log = log.filter((e) => upToSeq !== undefined && e.seq > upToSeq);
        epoch += 1;
        return Promise.resolve();
      });
      await renderPanel(true);

      await clickClear();
      expect(container.querySelectorAll("[data-testid^='server-activity-row-']")).toHaveLength(0);

      // A request arrives inside the Undo window and is shown.
      log = [...log, late];
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      expect(q("server-activity-row-3")).not.toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(UNDO_WINDOW_MS);
      });
      // Only what was shown when Clear was pressed is cleared.
      expect(clearActivity).toHaveBeenCalledWith("srv-1", 2);
      expect(log.map((e) => e.seq)).toEqual([3]);
      const rows = container.querySelectorAll("[data-testid^='server-activity-row-']");
      expect(rows).toHaveLength(1);
      expect(rows[0].getAttribute("data-testid")).toBe("server-activity-row-3");
    } finally {
      vi.useRealTimers();
    }
  });

  it("brings the cleared requests back on Undo and keeps the backend log (#9822)", async () => {
    vi.useFakeTimers();
    try {
      getActivity.mockResolvedValue(activity());
      await renderPanel();

      await clickClear();
      expect(container.querySelectorAll("[data-testid^='server-activity-row-']")).toHaveLength(0);

      await act(async () => undoOfLastToast()());
      expect(container.querySelectorAll("[data-testid^='server-activity-row-']")).toHaveLength(2);

      await act(async () => {
        vi.advanceTimersByTime(UNDO_WINDOW_MS);
      });
      expect(clearActivity).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says why a request failed in its row, not only on hover (#9822)", async () => {
    getActivity.mockResolvedValue(activity());
    await renderPanel();

    const failed = q("server-activity-row-2")!;
    expect(failed.hasAttribute("title")).toBe(false);
    expect(q("server-activity-detail-2")?.textContent).toBe("bad username or password");
    // Not by colour alone: the failure glyph and the word, beside the status.
    const status = failed.querySelector(".server-activity__status")!;
    expect(status.querySelector("[data-icon=failure]")).not.toBeNull();
    expect(status.textContent).toBe("Failed denied");

    const ok = q("server-activity-row-1")!;
    expect(ok.querySelector("[data-icon=failure]")).toBeNull();
    expect(q("server-activity-detail-1")).toBeNull();
    expect(ok.querySelector(".server-activity__status")?.textContent).toBe("ok");
  });

  it("shows a failed request without a detail with its glyph and no empty line", async () => {
    const bare = { ...entries[1], detail: undefined };
    getActivity.mockResolvedValue(activity({ entries: [entries[0], bare] }));
    await renderPanel();
    expect(q("server-activity-row-2")!.querySelector("[data-icon=failure]")).not.toBeNull();
    expect(q("server-activity-detail-2")).toBeNull();
  });

  it("says a failed read of a shown log through the shared failure line (#9822)", async () => {
    vi.useFakeTimers();
    try {
      getActivity.mockResolvedValueOnce(activity());
      getActivity.mockRejectedValue(new Error("no answer"));
      await renderPanel(true);
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      const line = q("server-activity-error-srv-1")!;
      expect(line.className).toContain("ui-inline-status");
      expect(line.getAttribute("data-kind")).toBe("error");
      expect(line.textContent).toBe("no answer");
      expect(container.querySelector(".server-access-log__error")).toBeNull();
      // The log it already read stays.
      expect(q("server-activity-row-1")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("copies the visible log as TSV", async () => {
    getActivity.mockResolvedValue(activity());
    await renderPanel();
    await act(async () => {
      q("server-activity-copy-srv-1")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true })
      );
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(text.split("\n")[0]).toContain("method");
    expect(text).toContain("firmware.bin");
  });

  it("leaves the connections and bytes to the counters above it (slice 9)", async () => {
    getActivity.mockResolvedValue(activity());
    await renderPanel(true);
    expect(q("server-activity-stat-active")).toBeNull();
    expect(q("server-activity-stat-sent")).toBeNull();
    expect(q("server-activity-close-srv-1")).toBeNull();
  });

  it("says that nobody has connected yet to a running server", async () => {
    const none = { ...activity().stats, totalConnections: 0, totalRequests: 0 };
    getActivity.mockResolvedValue(activity({ entries: [], stats: none }));
    await renderPanel(true);
    expect(q("server-activity-empty-srv-1")?.textContent).toBe(
      "Nobody has connected yet.Requests and connected devices appear here."
    );
    expect(q("server-activity-filter-srv-1")).toBeNull();
  });

  it("says who transfers now, the device first (T-005)", async () => {
    const transfer = { id: 1, method: "GET", path: "/big.iso", bytes: 2048, startedAt: "" };
    const currentTransfers = [
      { ...transfer, client: "10.0.0.7" },
      { ...transfer, id: 2 },
    ];
    getActivity.mockResolvedValue(activity({ stats: { ...activity().stats, currentTransfers } }));
    await renderPanel(true);
    const items = q("server-activity-transfers-srv-1")!.querySelectorAll("li");
    expect(items[0].textContent).toBe("10.0.0.7 · 2.0 KB so farGET /big.iso");
    expect(items[1].textContent).toContain("Unknown device · 2.0 KB so far");
  });

  it("does not say so once somebody has", async () => {
    const one = { ...activity().stats, totalConnections: 1, totalRequests: 0 };
    getActivity.mockResolvedValue(activity({ entries: [], stats: one }));
    await renderPanel(true);
    expect(container.textContent).not.toContain("Nobody has connected");
  });

  it("says that a running server's activity is not available, and reads it again", async () => {
    getActivity.mockResolvedValueOnce(null);
    getActivity.mockResolvedValue(activity());
    await renderPanel(true);
    expect(container.textContent).toContain("Activity is not available.");
    expect(container.textContent).not.toContain("appear here once the server runs");
    await act(async () => q("server-activity-retry-srv-1")!.click());
    expect(container.textContent).toContain("firmware.bin");
  });

  it("says why it cannot be read, and reads it again", async () => {
    getActivity.mockRejectedValueOnce(new Error("no answer"));
    getActivity.mockResolvedValue(activity());
    await renderPanel(true);
    expect(container.textContent).toContain("Activity is not available.no answer");
    await act(async () => q("server-activity-retry-srv-1")!.click());
    expect(container.textContent).toContain("firmware.bin");
  });

  it("has nothing to retry on a server that does not run", async () => {
    getActivity.mockResolvedValue(null);
    await renderPanel(false);
    expect(container.textContent).toContain("appear here once the server runs");
    expect(q("server-activity-retry-srv-1")).toBeNull();
  });

  it("says the agent is too old when it lacks the capability", async () => {
    getActivity.mockResolvedValue(null);
    await renderPanel(true, { name: "Lab Pi", supportsActivity: false });
    expect(container.textContent).toContain("Update agent Lab Pi");
    expect(q("server-activity-retry-srv-1")).toBeNull();
  });

  it("shows an agent-hosted server's log read from the agent", async () => {
    getActivity.mockResolvedValue(activity());
    await renderPanel(true, { name: "Lab Pi", supportsActivity: true });
    expect(container.textContent).toContain("firmware.bin");
    expect(container.textContent).not.toContain("not available");
  });

  it("polls incrementally from the last cursor while live", async () => {
    vi.useFakeTimers();
    try {
      getActivity.mockResolvedValue(activity());
      await renderPanel(true);
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      expect(getActivity).toHaveBeenLastCalledWith("srv-1", 2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("hostAgentFor", () => {
  it("derives the host agent's access-log support from its capabilities", () => {
    const agent = (caps?: object) =>
      ({ id: "a", name: "Pi", capabilities: caps }) as unknown as RemoteAgentDefinition;
    const loc = { kind: "agent" as const, agentId: "a" };
    expect(hostAgentFor(THIS_COMPUTER, [agent()])).toBeUndefined();
    expect(hostAgentFor(loc, [agent({ embeddedServerActivity: true })])).toEqual({
      name: "Pi",
      supportsActivity: true,
    });
    expect(hostAgentFor(loc, [agent({ maxSessions: 1 })])?.supportsActivity).toBe(false);
    // Unknown capabilities (agent not connected) are not flagged unsupported.
    expect(hostAgentFor(loc, [agent()])?.supportsActivity).toBe(true);
  });
});

describe("entryMatches / entryToTsv", () => {
  it("matches any visible field case-insensitively", () => {
    expect(entryMatches(entries[1], "ALICE")).toBe(true);
    expect(entryMatches(entries[0], "firmware")).toBe(true);
    expect(entryMatches(entries[0], "nomatch")).toBe(false);
    expect(entryMatches(entries[0], "  ")).toBe(true);
  });

  it("matches diacritic-insensitively (#4582)", () => {
    const entry = { ...entries[1], user: "Müller" };
    expect(entryMatches(entry, "muller")).toBe(true);
    expect(entryMatches(entry, "MÜLL")).toBe(true);
    expect(entryMatches(entry, "meier")).toBe(false);
  });

  it("renders one tab-separated line per entry", () => {
    const line = entryToTsv(entries[0]);
    expect(line.split("\t")).toHaveLength(9);
    expect(line).toContain("RRQ\tfirmware.bin\tok\t2048\t12");
  });
});
