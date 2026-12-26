import { describe, expect, it } from "vitest";
import type { TransferEntry } from "@/types/transfer";
import {
  countTransfers,
  indicatorSummaryParts,
  panelSummaryParts,
  sessionSummaryParts,
  summaryText,
} from "./transferSummary";

const rows = (...states: TransferEntry["state"][]): TransferEntry[] =>
  states.map((state, i) => ({ id: `t${i}`, state }) as TransferEntry);

describe("transfer summaries (#8310)", () => {
  it("counts rows by state, paused apart from active (#8474)", () => {
    expect(countTransfers(rows("active", "paused", "queued", "failed", "completed"))).toEqual({
      active: 1,
      paused: 1,
      queued: 1,
      completed: 1,
      failed: 1,
      cancelled: 0,
      pending: 3,
    });
  });

  it("the panel header names every state with rows", () => {
    const parts = panelSummaryParts(rows("active", "queued", "completed", "failed", "cancelled"));
    expect(summaryText(parts)).toBe("1 active · 1 queued · 1 done · 1 failed · 1 cancelled");
    expect(parts.filter((p) => p.failed).map((p) => p.text)).toEqual(["1 failed"]);
  });

  it("the panel header names paused rows apart from the running ones (#8474)", () => {
    const parts = panelSummaryParts(rows("active", "active", "paused", "queued"));
    expect(summaryText(parts)).toBe("2 active · 1 paused · 1 queued");
    expect(summaryText(panelSummaryParts(rows("paused")))).toBe("1 paused");
  });

  it.each([
    [["active", "failed", "failed"], "1 transferring · 2 failed"],
    [["completed", "failed", "failed"], "1 finished · 2 failed"],
    [["failed"], "1 failed"],
    [["completed", "cancelled"], "2 finished"],
    [["active", "queued"], "2 transferring"],
  ] as const)("the status-bar item for %j says %s", (states, text) => {
    expect(summaryText(indicatorSummaryParts(rows(...states)))).toBe(text);
  });

  it.each([
    [["active", "active", "failed"], "2 transfers in progress · 1 failed"],
    [["active"], "1 transfer in progress"],
    [["completed", "failed"], "1 transfer failed"],
    [["completed", "completed"], "2 transfers done"],
    [["cancelled"], "1 transfer cancelled"],
  ] as const)("the file browser line for %j says %s", (states, text) => {
    expect(summaryText(sessionSummaryParts(rows(...states)))).toBe(text);
  });

  it("marks exactly the failed part of every summary", () => {
    const states = rows("active", "failed");
    for (const parts of [
      panelSummaryParts(states),
      indicatorSummaryParts(states),
      sessionSummaryParts(states),
    ]) {
      expect(parts.filter((p) => p.failed)).toHaveLength(1);
    }
  });
});

describe("a folder copy counts once (#9133)", () => {
  const group = { id: "g1", name: "site", destination: "/srv/site" };
  const folder = (...states: TransferEntry["state"][]): TransferEntry[] =>
    states.map((state, i) => ({ id: `g${i}`, state, group }) as TransferEntry);

  it("the panel header counts a running folder copy as one active transfer", () => {
    const entries = [...folder("active", "completed", "completed"), ...rows("queued")];
    expect(summaryText(panelSummaryParts(entries))).toBe("1 active · 1 queued");
  });

  it("the status-bar item counts a folder copy once", () => {
    expect(summaryText(indicatorSummaryParts(folder("active", "queued", "completed")))).toBe(
      "1 transferring"
    );
  });

  it("the file browser's line counts a folder copy with a failed file as one failure", () => {
    expect(summaryText(sessionSummaryParts(folder("completed", "failed", "completed")))).toBe(
      "1 transfer failed"
    );
  });

  describe("a failed file inside a running folder copy still counts (#9293)", () => {
    const running = () => [...folder("active", "failed", "completed"), ...rows("active")];

    it("counts the failed file while the folder stays one active transfer", () => {
      expect(countTransfers(running())).toMatchObject({ active: 2, failed: 1, pending: 2 });
    });

    it("the panel header shows the failure beside the running count", () => {
      expect(summaryText(panelSummaryParts(running()))).toBe("2 active · 1 failed");
    });

    it("the status-bar item shows the failure beside the running count", () => {
      expect(summaryText(indicatorSummaryParts(running()))).toBe("2 transferring · 1 failed");
    });

    it("the file browser's line shows the failure beside the running count", () => {
      expect(summaryText(sessionSummaryParts(running()))).toBe(
        "2 transfers in progress · 1 failed"
      );
    });

    it("counts every failed file of a running folder copy", () => {
      const entries = folder("active", "failed", "failed", "paused");
      expect(summaryText(panelSummaryParts(entries))).toBe("1 active · 2 failed");
    });

    it("does not count a settled failed folder on top of its failed files", () => {
      const entries = [...folder("failed", "completed", "failed"), ...rows("failed")];
      expect(countTransfers(entries).failed).toBe(3);
      expect(summaryText(indicatorSummaryParts(entries))).toBe("3 failed");
    });

    it("keeps the same failed count while the folder runs and once it settled", () => {
      const before = countTransfers(folder("active", "failed")).failed;
      const after = countTransfers(folder("completed", "failed")).failed;
      expect(before).toBe(1);
      expect(after).toBe(before);
    });
  });
});
