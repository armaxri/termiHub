import { describe, expect, it } from "vitest";
import type { TransferEntry } from "@/types/transfer";
import {
  countTransfers,
  panelSummaryParts,
  shortSummaryParts,
  summaryText,
  TRANSFER_SUMMARY_WORDS,
} from "./transferSummary";

const rows = (...states: TransferEntry["state"][]): TransferEntry[] =>
  states.map((state, i) => ({ id: `t${i}`, state }) as TransferEntry);

/** A row paused until its dropped link reconnects (#9131). */
const waitingForLink = (id: string, extra: Partial<TransferEntry> = {}): TransferEntry =>
  ({
    id,
    state: "paused",
    error: "Connection lost",
    errorCode: "connection_lost",
    ...extra,
  }) as TransferEntry;

/** A row whose attempt failed on a dropped link and is retried (#9131). */
const retryingOnLink = (id: string): TransferEntry =>
  ({
    id,
    state: "active",
    error: "Connection lost",
    errorCode: "connection_lost",
    attempt: 1,
    maxAttempts: 3,
  }) as TransferEntry;

/** A relaunch paused until credentials are given (#3876). */
const waitingForCredentials = (id: string): TransferEntry =>
  ({ id, state: "paused", error: "Waiting for credentials" }) as TransferEntry;

describe("transfer summaries (#8310)", () => {
  it("counts rows by state, paused apart from active (#8474)", () => {
    expect(countTransfers(rows("active", "paused", "queued", "failed", "completed"))).toEqual({
      active: 1,
      waiting: 0,
      waitingForLink: 0,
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
    expect(summaryText(parts)).toBe("1 transferring · 1 queued · 1 done · 1 failed · 1 cancelled");
    expect(parts.filter((p) => p.failed).map((p) => p.text)).toEqual(["1 failed"]);
  });

  it("the panel header names paused rows apart from the running ones (#8474)", () => {
    const parts = panelSummaryParts(rows("active", "active", "paused", "queued"));
    expect(summaryText(parts)).toBe("2 transferring · 1 paused · 1 queued");
    expect(summaryText(panelSummaryParts(rows("paused")))).toBe("1 paused");
  });

  it.each([
    [["active", "failed", "failed"], "1 transferring · 2 failed"],
    [["completed", "failed", "failed"], "1 done · 2 failed"],
    [["failed"], "1 failed"],
    [["completed", "cancelled"], "1 done · 1 cancelled"],
    [["active", "queued"], "1 transferring · 1 queued"],
    [["active", "completed"], "1 transferring"],
    [["paused", "paused"], "2 paused"],
  ] as const)("the short summary for %j says %s", (states, text) => {
    expect(summaryText(shortSummaryParts(rows(...states)))).toBe(text);
  });

  it("marks exactly the failed part of every summary", () => {
    const states = rows("active", "failed");
    for (const parts of [panelSummaryParts(states), shortSummaryParts(states)]) {
      expect(parts.filter((p) => p.failed)).toHaveLength(1);
    }
  });
});

describe("every surface counts and words transfers the same way (#9405)", () => {
  it("1 running + 1 waiting for a reconnect is never '2 transferring'", () => {
    const entries = [...rows("active"), waitingForLink("w1")];
    expect(summaryText(panelSummaryParts(entries))).toBe(
      "1 transferring · 1 waiting for reconnect"
    );
    expect(summaryText(shortSummaryParts(entries))).toBe(
      "1 transferring · 1 waiting for reconnect"
    );
  });

  it("the screenshot case: a link-down retry and a link-down pause both wait", () => {
    const entries = [retryingOnLink("r1"), waitingForLink("w1")];
    expect(countTransfers(entries)).toMatchObject({
      active: 0,
      waiting: 2,
      waitingForLink: 2,
      paused: 0,
      pending: 2,
    });
    expect(summaryText(shortSummaryParts(entries))).toBe("2 waiting for reconnect");
  });

  it("everything paused reads 'paused', not 'transferring'", () => {
    expect(summaryText(shortSummaryParts(rows("paused", "paused", "paused")))).toBe("3 paused");
  });

  it("a pause waiting on credentials is 'waiting', not the user's own pause", () => {
    const entries = [waitingForCredentials("c1"), ...rows("paused")];
    expect(summaryText(shortSummaryParts(entries))).toBe("1 waiting · 1 paused");
  });

  it("names the link only when every waiting transfer waits for it", () => {
    const entries = [waitingForLink("w1"), waitingForCredentials("c1")];
    expect(summaryText(shortSummaryParts(entries))).toBe("2 waiting");
  });

  it("a waiting part is amber in both forms, and only that part", () => {
    const entries = [...rows("active", "failed"), waitingForLink("w1")];
    for (const parts of [panelSummaryParts(entries), shortSummaryParts(entries)]) {
      expect(parts.filter((p) => p.warning).map((p) => p.text)).toEqual([
        "1 waiting for reconnect",
      ]);
    }
    expect(summaryText(shortSummaryParts(entries))).toBe(
      "1 transferring · 1 waiting for reconnect · 1 failed"
    );
  });

  it("the short form is the full form without the finished counts while any runs", () => {
    const entries = [...rows("active", "queued", "completed", "failed", "cancelled")];
    const full = panelSummaryParts(entries).map((p) => p.key);
    const short = shortSummaryParts(entries).map((p) => p.key);
    expect(short).toEqual(full.filter((k) => k !== "completed" && k !== "cancelled"));
    expect(summaryText(shortSummaryParts(rows("completed", "failed")))).toBe(
      summaryText(panelSummaryParts(rows("completed", "failed")))
    );
  });

  it("uses one word for finished rows: done", () => {
    expect(TRANSFER_SUMMARY_WORDS.completed).toBe("done");
    for (const parts of [
      panelSummaryParts(rows("completed")),
      shortSummaryParts(rows("completed")),
    ]) {
      expect(summaryText(parts)).toBe("1 done");
    }
  });

  it("a paused folder copy with a file waiting for its link counts as one waiting", () => {
    const group = { id: "g1", name: "site", destination: "/srv/site" };
    const entries = [
      waitingForLink("g0", { group }),
      { id: "g1", state: "queued", group } as TransferEntry,
      { id: "g2", state: "completed", group } as TransferEntry,
    ];
    expect(summaryText(shortSummaryParts(entries))).toBe("1 waiting for reconnect");
  });
});

describe("a folder copy counts once (#9133)", () => {
  const group = { id: "g1", name: "site", destination: "/srv/site" };
  const folder = (...states: TransferEntry["state"][]): TransferEntry[] =>
    states.map((state, i) => ({ id: `g${i}`, state, group }) as TransferEntry);

  it("the panel header counts a running folder copy as one transferring", () => {
    const entries = [...folder("active", "completed", "completed"), ...rows("queued")];
    expect(summaryText(panelSummaryParts(entries))).toBe("1 transferring · 1 queued");
  });

  it("the short summary counts a folder copy once", () => {
    expect(summaryText(shortSummaryParts(folder("active", "queued", "completed")))).toBe(
      "1 transferring"
    );
  });

  it("the short summary counts a folder copy with a failed file as one failure", () => {
    expect(summaryText(shortSummaryParts(folder("completed", "failed", "completed")))).toBe(
      "1 failed"
    );
  });

  describe("a failed file inside a running folder copy still counts (#9293)", () => {
    const running = () => [...folder("active", "failed", "completed"), ...rows("active")];

    it("counts the failed file while the folder stays one active transfer", () => {
      expect(countTransfers(running())).toMatchObject({ active: 2, failed: 1, pending: 2 });
    });

    it("the panel header shows the failure beside the running count", () => {
      expect(summaryText(panelSummaryParts(running()))).toBe("2 transferring · 1 failed");
    });

    it("the short summary shows the failure beside the running count", () => {
      expect(summaryText(shortSummaryParts(running()))).toBe("2 transferring · 1 failed");
    });

    it("counts every failed file of a running folder copy", () => {
      const entries = folder("active", "failed", "failed", "paused");
      expect(summaryText(panelSummaryParts(entries))).toBe("1 transferring · 2 failed");
    });

    it("does not count a settled failed folder on top of its failed files", () => {
      const entries = [...folder("failed", "completed", "failed"), ...rows("failed")];
      expect(countTransfers(entries).failed).toBe(3);
      expect(summaryText(shortSummaryParts(entries))).toBe("3 failed");
    });

    it("keeps the same failed count while the folder runs and once it settled", () => {
      const before = countTransfers(folder("active", "failed")).failed;
      const after = countTransfers(folder("completed", "failed")).failed;
      expect(before).toBe(1);
      expect(after).toBe(before);
    });
  });
});
