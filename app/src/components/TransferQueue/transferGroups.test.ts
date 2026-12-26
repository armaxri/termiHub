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
