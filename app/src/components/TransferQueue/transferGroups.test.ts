import { describe, expect, it } from "vitest";
import type { TransferEntry } from "@/types/transfer";
import { fakeTransferEntry } from "@/test/transferHarness";
import {
  aggregateGroup,
  groupFailureText,
  groupLeftoverText,
  groupRowId,
  groupState,
  groupStatusLabel,
  groupTransferRows,
  transferUnits,
} from "./transferGroups";

const group = { id: "g1", name: "site", destination: "/srv/site" };

function member(id: string, overrides: Partial<TransferEntry> = {}): TransferEntry {
  return fakeTransferEntry(id, { sessionId: "s1", group, ...overrides });
}

describe("folder copy rows (#9133)", () => {
  it("sums the bytes, the total, the rate and the time left of the files", () => {
    const row = aggregateGroup(group, [
      member("a", { state: "completed", transferred: 300, totalBytes: 300, percent: 100 }),
      member("b", { state: "active", transferred: 100, totalBytes: 500, speedBytesPerSec: 50 }),
      member("c", { state: "queued", transferred: 0, totalBytes: 200 }),
    ]);
    expect(row.entry).toMatchObject({
      id: groupRowId("g1"),
      name: "site",
      path: "/srv/site",
      state: "active",
      transferred: 400,
      totalBytes: 1000,
      percent: 40,
      speedBytesPerSec: 50,
      etaSeconds: 12,
    });
    expect(row.filesDone).toBe(1);
    expect(row.filesTotal).toBe(3);
    expect(groupStatusLabel(row)).toBe("1 of 3 files");
  });

  it("has no total while a file's size is unknown", () => {
    const row = aggregateGroup(group, [
      member("a", { state: "active", transferred: 10, totalBytes: null, percent: null }),
      member("b", { state: "completed", transferred: 30, totalBytes: 30 }),
    ]);
    expect(row.entry.totalBytes).toBeNull();
    expect(row.entry.percent).toBeNull();
    expect(row.entry.transferred).toBe(40);
  });

  it("takes one state from its files", () => {
    const states = (...s: TransferEntry["state"][]) =>
      groupState(s.map((state, i) => member(`m${i}`, { state })));
    expect(states("completed", "active", "failed")).toBe("active");
    expect(states("completed", "paused", "queued")).toBe("paused");
    expect(states("completed", "queued")).toBe("queued");
    expect(states("completed", "failed", "cancelled")).toBe("failed");
    expect(states("completed", "cancelled")).toBe("cancelled");
    expect(states("completed", "completed")).toBe("completed");
  });

  it("names the first failure on the folder row", () => {
    const row = aggregateGroup(group, [
      member("a", { state: "completed" }),
      member("late", { state: "failed", name: "b.css", error: "disk full", updatedAt: 20 }),
      member("early", { state: "failed", name: "config.yml", error: "denied", updatedAt: 10 }),
    ]);
    expect(row.firstFailure?.id).toBe("early");
    expect(groupFailureText(row, (e) => `Couldn't upload ${e.name}.`)).toBe(
      "2 files failed. Couldn't upload config.yml."
    );
    expect(groupFailureText(aggregateGroup(group, [member("a")]), () => "x")).toBeNull();
  });

  it("makes one folder row per copy, in the place of its first file", () => {
    const other = { ...group, id: "g2", name: "docs" };
    const rows = groupTransferRows([
      fakeTransferEntry("solo"),
      member("a"),
      member("x", { group: other }),
      member("b"),
    ]);
    expect(rows.map((r) => (r.kind === "group" ? r.group.id : r.entry.id))).toEqual([
      "solo",
      "g1",
      "g2",
    ]);
    const first = rows[1];
    expect(first.kind === "group" && first.members.map((m) => m.id)).toEqual(["a", "b"]);
    expect(transferUnits([member("a"), member("b"), fakeTransferEntry("solo")])).toHaveLength(2);
  });

  it("sums the partials its failed files keep, once the copy stopped (#9135)", () => {
    const failed = aggregateGroup(group, [
      member("a", { state: "completed", transferred: 900, direction: "download" }),
      member("b", { state: "failed", transferred: 300, direction: "download", updatedAt: 1 }),
      member("c", { state: "failed", transferred: 200, direction: "download", updatedAt: 2 }),
    ]);
    expect(groupLeftoverText(failed, (e) => `${e.transferred} kept`)).toBe("500 kept");
    const running = aggregateGroup(group, [
      member("b", { state: "failed", transferred: 300, direction: "download" }),
      member("d", { state: "active" }),
    ]);
    expect(groupLeftoverText(running, () => "kept")).toBeNull();
  });
});

describe("folder copy rows with a planned walk (#9215)", () => {
  const planned = { ...group, totalFiles: 212, totalBytes: 10_000 };

  function plannedMember(id: string, overrides: Partial<TransferEntry> = {}): TransferEntry {
    return fakeTransferEntry(id, { sessionId: "s1", group: planned, ...overrides });
  }

  it("counts against the planned files and bytes from the first file on", () => {
    const row = aggregateGroup(planned, [
      plannedMember("a", {
        state: "active",
        transferred: 500,
        totalBytes: 1000,
        speedBytesPerSec: 100,
      }),
    ]);
    expect(row.filesTotal).toBe(212);
    expect(groupStatusLabel(row)).toBe("0 of 212 files");
    expect(row.entry).toMatchObject({ totalBytes: 10_000, percent: 5, etaSeconds: 95 });
  });

  it("reads '38 of 212 files' and a bar that only grows as files join", () => {
    const done = Array.from({ length: 38 }, (_, i) =>
      plannedMember(`d${i}`, { state: "completed", transferred: 100, totalBytes: 100 })
    );
    // Without a plan the bar would drop back as each new file joins the total.
    const before = aggregateGroup(planned, [
      ...done,
      plannedMember("x", { state: "active", transferred: 50, totalBytes: 100 }),
    ]);
    const after = aggregateGroup(planned, [
      ...done,
      plannedMember("x", { state: "completed", transferred: 100, totalBytes: 100 }),
      plannedMember("next", { state: "active", transferred: 0, totalBytes: 5000 }),
    ]);
    expect(groupStatusLabel(before)).toBe("38 of 212 files");
    expect(groupStatusLabel(after)).toBe("39 of 212 files");
    expect(before.entry.percent).toBe(39);
    expect(after.entry.percent).toBe(39);
    expect(after.entry.totalBytes).toBe(10_000);
  });

  it("keeps a bar while a started file's size is not known yet", () => {
    const row = aggregateGroup(planned, [
      plannedMember("a", { state: "active", transferred: 2500, totalBytes: null, percent: null }),
    ]);
    expect(row.entry.totalBytes).toBe(10_000);
    expect(row.entry.percent).toBe(25);
  });

  it("never counts fewer files or bytes than the copy already started or sent", () => {
    const small = { ...group, totalFiles: 1, totalBytes: 100 };
    const row = aggregateGroup(small, [
      fakeTransferEntry("a", {
        group: small,
        state: "completed",
        transferred: 300,
        totalBytes: 300,
      }),
      fakeTransferEntry("b", { group: small, state: "active", transferred: 50, totalBytes: 400 }),
    ]);
    expect(row.filesTotal).toBe(2);
    expect(row.entry.totalBytes).toBe(700);
    expect(row.entry.percent).toBe(50);
  });

  it("is done at 100% when every file landed, though fewer than planned", () => {
    // A file that disappeared mid-copy never starts: the row must not stay
    // stuck below 100% once the files that did start all landed.
    const row = aggregateGroup(planned, [
      plannedMember("a", { state: "completed", transferred: 100, totalBytes: 100 }),
      plannedMember("b", { state: "completed", transferred: 200, totalBytes: 200 }),
    ]);
    expect(row.entry.state).toBe("completed");
    expect(row.entry.percent).toBe(100);
    expect(row.entry.totalBytes).toBe(300);
    expect(row.filesTotal).toBe(2);
    expect(groupStatusLabel(row)).toBe("done");
  });

  it("counts the files started so far when the plan is not known", () => {
    const row = aggregateGroup(group, [member("a", { state: "active", totalBytes: 100 })]);
    expect(row.filesTotal).toBe(1);
    expect(row.entry.totalBytes).toBe(100);
  });

  it("reads a plan that only the copy's later files carry", () => {
    // The pane copy plans beside the copy: files started before the plan
    // finished carry the group without totals.
    const rows = groupTransferRows([
      member("a", { state: "completed", transferred: 100, totalBytes: 100 }),
      plannedMember("b", { state: "active", transferred: 0, totalBytes: 100 }),
    ]);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    if (row.kind !== "group") throw new Error("expected a folder row");
    expect(row.filesTotal).toBe(212);
    expect(row.entry.totalBytes).toBe(10_000);
  });
});
