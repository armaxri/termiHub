import { describe, it, expect } from "vitest";
import type { FileEntry } from "@/types/connection";
import {
  caseVariantNames,
  describeEntries,
  findNameConflicts,
  isAlreadyExistsError,
  isSameOrDescendant,
  keepBothName,
  planFileDrop,
} from "./fileDragMove";

function entry(path: string, isDirectory = false, writable: boolean | null = null): FileEntry {
  return {
    name: path.split("/").pop() ?? path,
    path,
    isDirectory,
    size: 0,
    modified: "",
    permissions: null,
    writable,
  };
}

describe("path helpers", () => {
  it("detects self and descendant destinations without prefix false-positives", () => {
    expect(isSameOrDescendant("/a/src", "/a/src")).toBe(true);
    expect(isSameOrDescendant("/a/src", "/a/src/deep/er")).toBe(true);
    expect(isSameOrDescendant("/a/src", "/a/src2")).toBe(false);
    expect(isSameOrDescendant("/a/src", "/a")).toBe(false);
  });
});

describe("planFileDrop", () => {
  it("accepts a move of a file into a sibling folder", () => {
    const f = entry("/home/u/a.txt");
    expect(planFileDrop([f], "/home/u/docs", "move")).toEqual({ kind: "ok", entries: [f] });
  });

  it('words every refusal as a "Couldn\'t …" toast title (#7012)', () => {
    // useFileMoveTransfer raises plan.message as an error toast title; the
    // error toast guard (errorToastCopy.test.ts, CHECKED_TITLES) relies on this.
    const d = entry("/home/u/docs", true);
    const f = entry("/srv/a.txt");
    const locked = entry("/srv/locked", true, false);
    for (const op of ["move", "copy"] as const) {
      const messages = [
        planFileDrop([], "/srv", op),
        planFileDrop([d], "/home/u/docs", op),
        planFileDrop([f], locked.path, op, locked),
      ].map((plan) => (plan.kind === "refuse" ? plan.message : `not refused: ${plan.kind}`));
      expect(messages).toEqual([
        `Couldn't ${op}: nothing is selected`,
        `Couldn't ${op} "docs" into itself`,
        `Couldn't ${op} into "locked": it is read-only`,
      ]);
    }
  });

  it("refuses moving a folder into itself", () => {
    const d = entry("/home/u/docs", true);
    const plan = planFileDrop([d], "/home/u/docs", "move");
    expect(plan).toMatchObject({
      kind: "refuse",
      reason: "into-self",
      hint: `Can't move "docs" into itself`,
    });
  });

  it("refuses moving or copying a folder into one of its descendants", () => {
    const d = entry("/home/u/docs", true);
    expect(planFileDrop([d], "/home/u/docs/sub", "move")).toMatchObject({
      kind: "refuse",
      reason: "into-self",
    });
    expect(planFileDrop([d], "/home/u/docs/sub", "copy")).toMatchObject({
      kind: "refuse",
      reason: "into-self",
    });
  });

  it("refuses a destination folder reported read-only", () => {
    const f = entry("/srv/a.txt");
    const dest = entry("/srv/locked", true, false);
    expect(planFileDrop([f], dest.path, "move", dest)).toMatchObject({
      kind: "refuse",
      reason: "read-only",
      hint: `Can't move into "locked": it is a read-only folder`,
    });
    expect(planFileDrop([f], dest.path, "copy", dest)).toMatchObject({
      hint: `Can't copy into "locked": it is a read-only folder`,
    });
  });

  it("allows a destination whose writability is unknown", () => {
    const f = entry("/srv/a.txt");
    const dest = entry("/srv/maybe", true, null);
    expect(planFileDrop([f], dest.path, "move", dest).kind).toBe("ok");
  });

  it("treats a drop into the entries' current folder as a no-op (move and copy)", () => {
    const f = entry("/home/u/a.txt");
    expect(planFileDrop([f], "/home/u", "move")).toEqual({ kind: "noop" });
    expect(planFileDrop([f], "/home/u/", "copy")).toEqual({ kind: "noop" });
  });

  it("keeps only entries that actually change folder in a mixed multi-select", () => {
    const a = entry("/home/u/a.txt");
    const b = entry("/home/u/docs/b.txt");
    expect(planFileDrop([a, b], "/home/u/docs", "move")).toEqual({ kind: "ok", entries: [a] });
  });

  it("refuses an empty request", () => {
    expect(planFileDrop([], "/x", "move")).toMatchObject({ kind: "refuse", reason: "empty" });
  });
});

describe("findNameConflicts / describeEntries", () => {
  it("lists entry names already present in the destination", () => {
    const a = entry("/x/a.txt");
    const b = entry("/x/b.txt");
    expect(findNameConflicts([a, b], ["b.txt", "c.txt"])).toEqual(["b.txt"]);
    expect(findNameConflicts([a], [])).toEqual([]);
  });

  it("matches a name that differs only in case on a case-insensitive destination (#7728)", () => {
    const readme = entry("/r/Readme.md");
    // Exact by default: a case-sensitive destination holds both.
    expect(findNameConflicts([readme], ["README.md"])).toEqual([]);
    // Folded where the destination is case-insensitive (macOS, Windows).
    expect(findNameConflicts([readme], ["README.md"], true)).toEqual(["Readme.md"]);
    // A name in another Unicode normalization form names the same file there too.
    const cafe = entry("/r/caf\u00e9.txt");
    expect(findNameConflicts([cafe], ["cafe\u0301.txt"], true)).toEqual(["caf\u00e9.txt"]);
  });

  it("maps each entry to the existing spelling it would replace (#7728)", () => {
    const entries = [entry("/r/Readme.md"), entry("/r/a.txt"), entry("/r/new.txt")];
    expect(caseVariantNames(entries, ["README.md", "a.txt"])).toEqual({
      "/r/Readme.md": "README.md",
    });
  });

  it("describes one entry by name and several by count", () => {
    expect(describeEntries([entry("/x/a.txt")])).toBe('"a.txt"');
    expect(describeEntries([entry("/x/a"), entry("/x/b")])).toBe("2 items");
  });
});

describe("keepBothName (#5157)", () => {
  it("numbers the stem before the extension", () => {
    expect(keepBothName("report.txt", ["report.txt"])).toBe("report (1).txt");
  });

  it("skips numbers already taken", () => {
    expect(keepBothName("report.txt", ["report.txt", "report (1).txt", "report (2).txt"])).toBe(
      "report (3).txt"
    );
  });

  it("suffixes a dotfile, an extension-less name and a folder at the end", () => {
    expect(keepBothName(".bashrc", [".bashrc"])).toBe(".bashrc (1)");
    expect(keepBothName("README", ["README"])).toBe("README (1)");
    expect(keepBothName("v1.2", ["v1.2"], true)).toBe("v1.2 (1)");
  });
});

describe("isAlreadyExistsError (#5157)", () => {
  it("recognises the no-clobber refusals", () => {
    expect(isAlreadyExistsError("IO error: /a already exists")).toBe(true);
    expect(isAlreadyExistsError(new Error("File exists (os error 17)"))).toBe(true);
    expect(isAlreadyExistsError({ code: "io", message: "EEXIST" })).toBe(true);
  });

  it("does not match other failures", () => {
    expect(isAlreadyExistsError(new Error("permission denied"))).toBe(false);
  });
});
