/**
 * The partial-restore summary toast (#8555): a failed or partial restore at
 * startup is a warning that stays until it is seen, names the failed tabs and
 * offers the useful recovery — "Reconnect failed tabs" when a tab can be
 * retried, otherwise "Show tab".
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const { warning, info, success } = vi.hoisted(() => ({
  warning: vi.fn((_m: unknown, _o?: unknown) => "id"),
  info: vi.fn((_m: unknown, _o?: unknown) => "id"),
  success: vi.fn((_m: unknown, _o?: unknown) => "id"),
}));
vi.mock("@/components/ui", () => ({ toast: { warning, info, success } }));

import { failedTabsLine, raiseRestoreSummary } from "./restoreHelpers";

interface Opts {
  description?: string;
  details?: string[];
  duration?: number;
  action?: { label: string; onClick: () => void };
  link?: { label: string; onClick: () => void };
  testId?: string;
}

function lastWarning(): { message: string; opts: Opts } {
  expect(warning).toHaveBeenCalledTimes(1);
  const [message, opts] = warning.mock.calls[0];
  return { message: String(message), opts: opts as Opts };
}

beforeEach(() => vi.clearAllMocks());

describe("raiseRestoreSummary — partial restore", () => {
  it("is a warning with no auto-dismiss, failed names and reasons, and the bulk retry", () => {
    const onReconnect = vi.fn();
    raiseRestoreSummary(
      { total: 5, restored: 3, failed: 2 },
      {
        retryTabIds: ["t4"],
        onReconnect,
        failedTabs: [
          { title: "prod-db", reason: "Connection refused\nat line 2" },
          { title: "build box", reason: "Agent not reachable" },
        ],
        onShow: vi.fn(),
      }
    );
    expect(info).not.toHaveBeenCalled();
    const { message, opts } = lastWarning();
    expect(message).toBe("Restored 3 of 5 tabs — 2 could not reconnect");
    // toast.warning persists by default; the summary must not set a lifetime.
    expect(opts.duration).toBeUndefined();
    expect(opts.description).toBe("“prod-db” and “build box”");
    expect(opts.details).toEqual([
      "“prod-db”: Connection refused",
      "“build box”: Agent not reachable",
    ]);
    expect(opts.action?.label).toBe("Reconnect failed tabs");
    opts.action?.onClick();
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(opts.testId).toBe("restore-partial-summary");
  });

  it("links Show tab when nothing can be retried, and still names the tabs (#9226)", () => {
    const onShow = vi.fn();
    raiseRestoreSummary(
      { total: 2, restored: 1, failed: 1 },
      {
        retryTabIds: [],
        onReconnect: vi.fn(),
        failedTabs: [{ title: "edge agent", reason: "Host key changed" }],
        onShow,
      }
    );
    const { opts } = lastWarning();
    expect(opts.duration).toBeUndefined();
    expect(opts.details).toEqual(["“edge agent”: Host key changed"]);
    expect(opts.action).toBeUndefined();
    expect(opts.link?.label).toBe("Show tab");
    opts.link?.onClick();
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it("caps the names line after three and lists every tab behind Details", () => {
    const failedTabs = ["a", "b", "c", "d", "e"].map((title) => ({ title }));
    raiseRestoreSummary(
      { total: 6, restored: 1, failed: 5 },
      { retryTabIds: [], onReconnect: vi.fn(), failedTabs }
    );
    const { opts } = lastWarning();
    expect(opts.description).toBe("“a”, “b” and 3 more");
    expect(opts.details).toEqual(["“a”", "“b”", "“c”", "“d”", "“e”"]);
    // No tab to show and nothing to retry: no button.
    expect(opts.action).toBeUndefined();
  });

  it("keeps Details closed when the names line already says everything", () => {
    raiseRestoreSummary(
      { total: 3, restored: 2, failed: 1 },
      { retryTabIds: [], onReconnect: vi.fn(), failedTabs: [{ title: "Shell C" }] }
    );
    expect(lastWarning().opts.details).toBeUndefined();
  });

  it("still raises a success toast when every tab connected", () => {
    raiseRestoreSummary(
      { total: 3, restored: 3, failed: 0 },
      { retryTabIds: [], onReconnect: vi.fn() }
    );
    expect(warning).not.toHaveBeenCalled();
    expect(success).toHaveBeenCalledWith("Restored 3 tabs", { id: undefined });
  });
});

/** The summary title for one settled cohort (#9799). */
function titleOf(summary: Parameters<typeof raiseRestoreSummary>[0]): string {
  vi.clearAllMocks();
  raiseRestoreSummary(summary, { retryTabIds: [], onReconnect: vi.fn() });
  const call = summary.failed === 0 ? success.mock.calls[0] : warning.mock.calls[0];
  return String(call[0]);
}

describe("raiseRestoreSummary — worded for what placed the tabs (#9799)", () => {
  it("words a startup restore as before, also when the kind is given", () => {
    expect(titleOf({ total: 1, restored: 1, failed: 0, kind: "restore" })).toBe("Restored 1 tab");
    expect(titleOf({ total: 5, restored: 5, failed: 0, kind: "restore" })).toBe("Restored 5 tabs");
    expect(titleOf({ total: 5, restored: 3, failed: 2, kind: "restore" })).toBe(
      "Restored 3 of 5 tabs — 2 could not reconnect"
    );
  });

  it("names the launched workspace and says the tabs opened", () => {
    expect(titleOf({ total: 5, restored: 5, failed: 0, kind: "launch", name: "Prod" })).toBe(
      "Opened “Prod” · 5 tabs"
    );
    expect(titleOf({ total: 1, restored: 1, failed: 0, kind: "launch", name: "Prod" })).toBe(
      "Opened “Prod” · 1 tab"
    );
    expect(titleOf({ total: 5, restored: 3, failed: 2, kind: "launch", name: "Prod" })).toBe(
      "Opened 3 of 5 tabs of “Prod” — 2 couldn't connect"
    );
  });

  it("still says opened for a launch that carries no name", () => {
    expect(titleOf({ total: 2, restored: 2, failed: 0, kind: "launch" })).toBe("Opened 2 tabs");
    expect(titleOf({ total: 2, restored: 1, failed: 1, kind: "launch" })).toBe(
      "Opened 1 of 2 tabs — 1 couldn't connect"
    );
  });

  it("words the bulk retry as a reconnect", () => {
    expect(titleOf({ total: 2, restored: 2, failed: 0, kind: "reconnect" })).toBe(
      "Reconnected 2 tabs"
    );
    expect(titleOf({ total: 1, restored: 1, failed: 0, kind: "reconnect" })).toBe(
      "Reconnected 1 tab"
    );
    expect(titleOf({ total: 2, restored: 1, failed: 1, kind: "reconnect" })).toBe(
      "Reconnected 1 of 2 tabs — 1 still failing"
    );
  });

  it("keeps the recovery of a partial launch exactly as for a restore", () => {
    const onReconnect = vi.fn();
    raiseRestoreSummary(
      { total: 2, restored: 1, failed: 1, kind: "launch", name: "Prod", toastId: "t-1" },
      { retryTabIds: ["a"], onReconnect, failedTabs: [{ title: "db" }] }
    );
    const { opts } = lastWarning();
    expect(opts.action?.label).toBe("Reconnect failed tabs");
    expect(opts.description).toBe("“db”");
    expect(opts.testId).toBe("restore-partial-summary");
    expect((opts as Opts & { id?: string }).id).toBe("t-1");
  });
});

describe("failedTabsLine", () => {
  it("counts tabs it cannot name", () => {
    expect(failedTabsLine([{ title: "A" }], 3)).toBe("“A” and 2 other tabs");
    expect(failedTabsLine([], 2)).toBe("2 tabs");
    expect(failedTabsLine([{ title: "A" }], 2)).toBe("“A” and 1 other tab");
  });
});
