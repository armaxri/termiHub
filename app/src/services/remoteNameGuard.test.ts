import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FileEntry } from "@/types/connection";

const ui = vi.hoisted(() => ({ toast: { failure: vi.fn() } }));
vi.mock("@/components/ui", () => ui);

import { RemoteNameGuard } from "./remoteNameGuard";

function named(name: string): FileEntry {
  return { name, path: `/r/${name}`, isDirectory: false, size: 1, modified: "" } as FileEntry;
}

beforeEach(() => vi.clearAllMocks());

/** Skipping and reporting remote names that are not one path component (#7293). */
describe("RemoteNameGuard", () => {
  it("accepts a safe name and records a rejected one", () => {
    const guard = new RemoteNameGuard(false);
    expect(guard.accept(named("ok.txt"))).toBe(true);
    expect(guard.accept(named("../x"))).toBe(false);
    expect(guard.rejected).toEqual([{ path: "/r/../x", name: "../x", problem: "separator" }]);
  });

  it("reports nothing when nothing was skipped", () => {
    new RemoteNameGuard(false).report();
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("names a single skipped entry with its reason, control characters shown", () => {
    const guard = new RemoteNameGuard(false);
    guard.accept(named("a\nb"));
    guard.report(true);
    expect(ui.toast.failure).toHaveBeenCalledWith({
      title: "Couldn't copy “a\\nb”",
      reason:
        "It was skipped because the name contains a control character, so it could land outside the folder or under another name.",
      next: "The source folder was kept.",
      details: ["/r/a\\nb: the name contains a control character"],
    });
  });

  it("refuses a picked entry with an unsafe name, and passes a safe one", () => {
    const guard = new RemoteNameGuard(true);
    expect(() => guard.require(named("CON"))).toThrow(
      "“CON” can't be copied here because the name is reserved on Windows."
    );
    expect(() => guard.require(named("ok.txt"))).not.toThrow();
  });
});

/** A name the backend flagged as not valid UTF-8 is skipped by its flag (#7735). */
describe("RemoteNameGuard — flagged undecodable names", () => {
  it("rejects a flagged entry even when its lossy name has no U+FFFD", () => {
    const guard = RemoteNameGuard.forLocalSource();
    const flagged = { ...named("cafe.txt"), undecodableName: true };
    expect(guard.accept(flagged)).toBe(false);
    expect(guard.rejected).toEqual([
      { path: "/r/cafe.txt", name: "cafe.txt", problem: "undecodable" },
    ]);
    expect(() => guard.require(flagged)).toThrow(/not valid text/);
  });

  it("still accepts the same name when it is not flagged", () => {
    const guard = RemoteNameGuard.forLocalSource();
    expect(guard.accept(named("cafe.txt"))).toBe(true);
  });
});
