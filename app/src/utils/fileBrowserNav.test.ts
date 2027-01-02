import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  collapseCrumbs,
  splitPathSegments,
  sortEntries,
  filterEntries,
  filterHiddenEntries,
  isHiddenEntry,
  resolveShowHiddenFiles,
  DEFAULT_SHOW_HIDDEN_FILES,
  resolveFileSort,
  DEFAULT_FILE_SORT,
  findTypeAheadIndex,
  typeAheadActive,
  typeAheadAppend,
  TYPE_AHEAD_RESET_MS,
  resolveSymlinkTarget,
  sortNeedsMenu,
  SORT_COLUMN_MIN_WIDTH,
} from "./fileBrowserNav";
import type { FileEntry } from "@/types/connection";

function entry(name: string, over: Partial<FileEntry> = {}): FileEntry {
  return {
    name,
    path: `/${name}`,
    isDirectory: false,
    size: 0,
    modified: "2026-01-01T00:00:00Z",
    permissions: null,
    writable: null,
    ...over,
  };
}

describe("splitPathSegments", () => {
  it("splits a POSIX path into cumulative crumbs", () => {
    expect(splitPathSegments("/home/user/projects")).toEqual([
      { label: "/", path: "/" },
      { label: "home", path: "/home" },
      { label: "user", path: "/home/user" },
      { label: "projects", path: "/home/user/projects" },
    ]);
  });

  it("returns a single root crumb for '/'", () => {
    expect(splitPathSegments("/")).toEqual([{ label: "/", path: "/" }]);
  });

  it("splits a Windows drive path with the drive as root", () => {
    expect(splitPathSegments("C:/Users/test")).toEqual([
      { label: "C:", path: "C:/" },
      { label: "Users", path: "C:/Users" },
      { label: "test", path: "C:/Users/test" },
    ]);
  });

  it("normalizes backslashes before splitting", () => {
    expect(splitPathSegments("C:\\Users\\test")).toEqual([
      { label: "C:", path: "C:/" },
      { label: "Users", path: "C:/Users" },
      { label: "test", path: "C:/Users/test" },
    ]);
  });

  it("keeps the WSL UNC prefix as a single root crumb", () => {
    expect(splitPathSegments("//wsl$/Ubuntu/home/user")).toEqual([
      { label: "//wsl$/Ubuntu", path: "//wsl$/Ubuntu" },
      { label: "home", path: "//wsl$/Ubuntu/home" },
      { label: "user", path: "//wsl$/Ubuntu/home/user" },
    ]);
  });

  it("treats a bare drive root as a single crumb", () => {
    expect(splitPathSegments("C:/")).toEqual([{ label: "C:", path: "C:/" }]);
  });

  it("returns an empty array for an empty path", () => {
    expect(splitPathSegments("")).toEqual([]);
  });
});

describe("sortEntries", () => {
  const entries: FileEntry[] = [
    entry("banana.txt", { size: 30, modified: "2026-01-03T00:00:00Z" }),
    entry("apple.txt", { size: 10, modified: "2026-01-01T00:00:00Z" }),
    entry("zeta", { isDirectory: true, size: 0, modified: "2026-01-05T00:00:00Z" }),
    entry("cherry.txt", { size: 20, modified: "2026-01-02T00:00:00Z" }),
    entry("alpha", { isDirectory: true, size: 0, modified: "2026-01-04T00:00:00Z" }),
  ];

  it("always groups directories before files", () => {
    const sorted = sortEntries(entries, "name", "asc");
    expect(sorted.slice(0, 2).every((e) => e.isDirectory)).toBe(true);
    expect(sorted.slice(2).every((e) => !e.isDirectory)).toBe(true);
  });

  it("sorts by name ascending within groups", () => {
    const sorted = sortEntries(entries, "name", "asc");
    expect(sorted.map((e) => e.name)).toEqual([
      "alpha",
      "zeta",
      "apple.txt",
      "banana.txt",
      "cherry.txt",
    ]);
  });

  it("sorts by name descending within groups but keeps dirs first", () => {
    const sorted = sortEntries(entries, "name", "desc");
    expect(sorted.map((e) => e.name)).toEqual([
      "zeta",
      "alpha",
      "cherry.txt",
      "banana.txt",
      "apple.txt",
    ]);
  });

  it("sorts files by size ascending", () => {
    const sorted = sortEntries(entries, "size", "asc").filter((e) => !e.isDirectory);
    expect(sorted.map((e) => e.name)).toEqual(["apple.txt", "cherry.txt", "banana.txt"]);
  });

  it("sorts files by modified time descending", () => {
    const sorted = sortEntries(entries, "modified", "desc").filter((e) => !e.isDirectory);
    expect(sorted.map((e) => e.name)).toEqual(["banana.txt", "cherry.txt", "apple.txt"]);
  });

  it("hides attribute-hidden Windows entries the same way (#7185)", () => {
    const profile: FileEntry[] = [
      entry("AppData", { isDirectory: true, hidden: true }),
      entry("Documents", { isDirectory: true }),
      entry("NTUSER.DAT", { hidden: true }),
      entry("desktop.ini", { hidden: true }),
    ];
    expect(filterHiddenEntries(profile, false).map((e) => e.name)).toEqual(["Documents"]);
    expect(filterHiddenEntries(profile, true)).toHaveLength(4);
  });

  it("does not mutate the input array", () => {
    const copy = [...entries];
    sortEntries(entries, "size", "desc");
    expect(entries).toEqual(copy);
  });
});

describe("filterEntries", () => {
  const entries: FileEntry[] = [entry("README.md"), entry("main.rs"), entry("Cargo.toml")];

  it("returns all entries for an empty query", () => {
    expect(filterEntries(entries, "")).toHaveLength(3);
  });

  it("filters case-insensitively by substring", () => {
    expect(filterEntries(entries, "ar").map((e) => e.name)).toEqual(["Cargo.toml"]);
  });

  it("matches the readme regardless of case", () => {
    expect(filterEntries(entries, "readme").map((e) => e.name)).toEqual(["README.md"]);
  });

  it("matches diacritic-insensitively (#4582)", () => {
    const named = [entry("Müller.txt"), entry("notes.md")];
    expect(filterEntries(named, "muller").map((e) => e.name)).toEqual(["Müller.txt"]);
    expect(filterEntries(named, "  MÜLL ").map((e) => e.name)).toEqual(["Müller.txt"]);
  });
});

describe("resolveShowHiddenFiles (#7145)", () => {
  it("shows hidden entries when the preference was never saved", () => {
    expect(DEFAULT_SHOW_HIDDEN_FILES).toBe(true);
    expect(resolveShowHiddenFiles(undefined)).toBe(true);
    expect(resolveShowHiddenFiles(null)).toBe(true);
  });

  it("respects an explicitly saved choice", () => {
    expect(resolveShowHiddenFiles(false)).toBe(false);
    expect(resolveShowHiddenFiles(true)).toBe(true);
  });
});

describe("resolveFileSort (#10180)", () => {
  it("sorts by name, ascending, when no sort was saved", () => {
    expect(DEFAULT_FILE_SORT).toEqual({ key: "name", dir: "asc" });
    expect(resolveFileSort(undefined)).toEqual({ key: "name", dir: "asc" });
    expect(resolveFileSort(null)).toEqual({ key: "name", dir: "asc" });
  });

  it("uses a saved sort", () => {
    expect(resolveFileSort({ key: "modified", dir: "desc" })).toEqual({
      key: "modified",
      dir: "desc",
    });
  });

  it("falls back to name, ascending, for a value it cannot read", () => {
    const unknownKey = { key: "owner", dir: "desc" } as unknown as Parameters<
      typeof resolveFileSort
    >[0];
    expect(resolveFileSort(unknownKey)).toEqual({ key: "name", dir: "asc" });
  });
});

describe("isHiddenEntry", () => {
  it("marks dot-prefixed names only", () => {
    expect(isHiddenEntry(entry(".conan", { isDirectory: true }))).toBe(true);
    expect(isHiddenEntry(entry(".ssh"))).toBe(true);
    expect(isHiddenEntry(entry("README.md"))).toBe(false);
    expect(isHiddenEntry(entry("a.b"))).toBe(false);
  });

  it("marks entries the backend flagged with the Windows hidden attribute (#7185)", () => {
    expect(isHiddenEntry(entry("NTUSER.DAT", { hidden: true }))).toBe(true);
    expect(isHiddenEntry(entry("AppData", { isDirectory: true, hidden: true }))).toBe(true);
    expect(isHiddenEntry(entry("Documents", { isDirectory: true, hidden: false }))).toBe(false);
    // A dot-name stays hidden even when the backend says the attribute is off.
    expect(isHiddenEntry(entry(".ssh", { hidden: false }))).toBe(true);
  });
});

describe("filterHiddenEntries", () => {
  const entries: FileEntry[] = [
    entry(".bashrc"),
    entry("README.md"),
    entry(".git", { isDirectory: true }),
    entry("src", { isDirectory: true }),
  ];

  it("hides dot-prefixed files and directories when switched off", () => {
    expect(filterHiddenEntries(entries, false).map((e) => e.name)).toEqual(["README.md", "src"]);
  });

  it("shows every entry when hidden files are toggled on", () => {
    expect(filterHiddenEntries(entries, true).map((e) => e.name)).toEqual([
      ".bashrc",
      "README.md",
      ".git",
      "src",
    ]);
  });

  it("does not mutate the input array", () => {
    const copy = [...entries];
    filterHiddenEntries(entries, false);
    expect(entries).toEqual(copy);
  });
});

describe("findTypeAheadIndex", () => {
  const entries: FileEntry[] = [entry("alpha"), entry("apple"), entry("banana"), entry("cherry")];
  const byName = (e: FileEntry) => e.name;

  it("finds the first match advancing past the current index", () => {
    expect(findTypeAheadIndex(entries, byName, "a", 0, true)).toBe(1);
  });

  it("stays on the current match when extending the buffer", () => {
    expect(findTypeAheadIndex(entries, byName, "ap", 1, false)).toBe(1);
  });

  it("wraps around to the start", () => {
    expect(findTypeAheadIndex(entries, byName, "a", 1, true)).toBe(0);
  });

  it("returns -1 when nothing matches", () => {
    expect(findTypeAheadIndex(entries, byName, "z", 0, true)).toBe(-1);
  });

  it("returns -1 for an empty buffer", () => {
    expect(findTypeAheadIndex(entries, byName, "", 0, true)).toBe(-1);
  });
});

describe("resolveSymlinkTarget", () => {
  it("returns the link's own path when no target is known", () => {
    const e = entry("link", { path: "/pub/link", isSymlink: true });
    expect(resolveSymlinkTarget(e)).toBe("/pub/link");
  });

  it("uses an absolute target as-is (normalized)", () => {
    const e = entry("link", {
      path: "/pub/link",
      isSymlink: true,
      symlinkTarget: "/etc/target",
    });
    expect(resolveSymlinkTarget(e)).toBe("/etc/target");
  });

  it("resolves a relative target against the link's parent directory", () => {
    const e = entry("link", {
      path: "/pub/docs/link",
      isSymlink: true,
      symlinkTarget: "../shared",
    });
    expect(resolveSymlinkTarget(e)).toBe("/pub/shared");
  });

  it("collapses . and .. segments in the resolved path", () => {
    const e = entry("link", {
      path: "/a/b/link",
      isSymlink: true,
      symlinkTarget: "./x/../y",
    });
    expect(resolveSymlinkTarget(e)).toBe("/a/b/y");
  });
});

describe("collapseCrumbs", () => {
  // "/" + "home" + "user" + "projects" + "leaf"
  const widths = [10, 40, 40, 60, 50];
  const ellipsisWidth = 20;
  const hidden = (available: number | null) => collapseCrumbs({ available, widths, ellipsisWidth });

  it("hides nothing when the width is unknown or the path fits", () => {
    expect(hidden(null)).toEqual({ hiddenStart: 0, hiddenEnd: 0 });
    expect(hidden(200)).toEqual({ hiddenStart: 0, hiddenEnd: 0 });
  });

  it("keeps the root, the leaf and as many nearest ancestors as fit", () => {
    // 10 root + 20 "…" + 50 leaf = 80; + 60 "projects" = 140.
    expect(hidden(150)).toEqual({ hiddenStart: 1, hiddenEnd: 3 });
    expect(hidden(139)).toEqual({ hiddenStart: 1, hiddenEnd: 4 });
  });

  it("drops the root when not even a minimum leaf fits beside it", () => {
    expect(hidden(75)).toEqual({ hiddenStart: 0, hiddenEnd: 4 });
  });

  it("keeps the direct parent middle-truncated when enough room is left (#5624)", () => {
    // root 10 + "…" 20 + leaf 50 = 80; "projects" needs 60, but 135 leaves 55.5.
    const wide = [10, 40, 40, 160, 50];
    expect(
      collapseCrumbs({ available: 160, widths: wide, ellipsisWidth, minTruncatedWidth: 48 })
    ).toEqual({ hiddenStart: 1, hiddenEnd: 3, parentWidth: 80 });
  });

  it("drops the parent when the room left is below the truncation minimum", () => {
    const wide = [10, 40, 40, 160, 50];
    expect(
      collapseCrumbs({ available: 120, widths: wide, ellipsisWidth, minTruncatedWidth: 48 })
    ).toEqual({ hiddenStart: 1, hiddenEnd: 4 });
  });

  it("gives the fold's room to the parent when nothing else would be hidden", () => {
    // "/" + parent + leaf: no fold is needed once the parent truncates.
    expect(
      collapseCrumbs({
        available: 120,
        widths: [10, 200, 50],
        ellipsisWidth,
        minTruncatedWidth: 48,
      })
    ).toEqual({ hiddenStart: 1, hiddenEnd: 1, parentWidth: 60 });
  });

  it("keeps the root, the fold and a cut leaf when the leaf alone is too wide (#6387, #6698)", () => {
    // The leaf alone (300) is wider than the row: every ancestor folds and the
    // leaf is cut, but the "…" stays so the ancestors are reachable (#6698).
    expect(
      collapseCrumbs({ available: 200, widths: [10, 40, 40, 60, 300], ellipsisWidth })
    ).toEqual({ hiddenStart: 1, hiddenEnd: 4, leafCut: true });
  });

  it("keeps a Windows drive beside the fold and a cut leaf down to the minimum (#6698)", () => {
    // "C:" 15 + "…" 20 + a 64px minimum leaf = 99.
    const win = [15, 40, 40, 300];
    expect(collapseCrumbs({ available: 99, widths: win, ellipsisWidth })).toEqual({
      hiddenStart: 1,
      hiddenEnd: 3,
      leafCut: true,
    });
    // The fold outranks the drive: below that, the root folds first.
    expect(collapseCrumbs({ available: 98, widths: win, ellipsisWidth })).toEqual({
      hiddenStart: 0,
      hiddenEnd: 3,
      leafCut: true,
    });
  });

  it("drops the fold only when even '…' and a minimum leaf do not fit (#6698)", () => {
    // "…" 20 + 64 = 84.
    const win = [15, 40, 40, 300];
    expect(collapseCrumbs({ available: 84, widths: win, ellipsisWidth }).foldDropped).toBe(
      undefined
    );
    expect(collapseCrumbs({ available: 83, widths: win, ellipsisWidth })).toEqual({
      hiddenStart: 1,
      hiddenEnd: 3,
      leafCut: true,
      foldDropped: true,
    });
  });

  it("keeps the drive beside a minimum leaf when the fold is dropped (#7252)", () => {
    // The narrow transfer pane on Windows: no room for "…" + a 64px leaf, but
    // "C:" 15 + 64 = 79 fits, so the drive stays and the leaf takes the rest.
    const win = [15, 40, 40, 300];
    expect(collapseCrumbs({ available: 79, widths: win, ellipsisWidth })).toEqual({
      hiddenStart: 1,
      hiddenEnd: 3,
      leafCut: true,
      foldDropped: true,
    });
    // Only below that does the leaf take the whole row.
    expect(collapseCrumbs({ available: 78, widths: win, ellipsisWidth })).toEqual({
      hiddenStart: 0,
      hiddenEnd: 3,
      leafCut: true,
      foldDropped: true,
    });
  });

  it("folds the root before it cuts a leaf that fits beside the fold (#8119)", () => {
    // "C:" 15 + "…" 20 + leaf 107 = 142 > 140: the leaf stays whole and the
    // drive gives way (it used to cut the leaf to keep the drive, #6396).
    const win = [15, 44, 61, 41, 136, 107];
    expect(collapseCrumbs({ available: 140, widths: win, ellipsisWidth })).toEqual({
      hiddenStart: 0,
      hiddenEnd: 5,
    });
    expect(collapseCrumbs({ available: 100, widths: [15, 44, 70], ellipsisWidth })).toEqual({
      hiddenStart: 0,
      hiddenEnd: 2,
    });
  });

  it("drops the fold before it cuts a leaf that fits the row on its own (#8119)", () => {
    // Leaf 50 fits 65, "…" 20 beside it does not: the fold goes, the leaf stays
    // whole, and the root 10 stays beside it while it fits (#7252).
    expect(hidden(65)).toEqual({ hiddenStart: 1, hiddenEnd: 4, foldDropped: true });
    expect(hidden(59)).toEqual({ hiddenStart: 0, hiddenEnd: 4, foldDropped: true });
    expect(hidden(50)).toEqual({ hiddenStart: 0, hiddenEnd: 4, foldDropped: true });
    // Only a leaf wider than the row is cut.
    expect(hidden(49).leafCut).toBe(true);
  });

  it("folds the root of a two-segment path before it cuts the leaf (#8119)", () => {
    // "/" 15 + leaf 70 = 85 > 80, the leaf alone fits: the root goes.
    expect(collapseCrumbs({ available: 80, widths: [15, 70], ellipsisWidth })).toEqual({
      hiddenStart: 0,
      hiddenEnd: 1,
      foldDropped: true,
    });
    // A leaf wider than the row keeps the root beside it while a minimum leaf fits.
    expect(collapseCrumbs({ available: 80, widths: [15, 200], ellipsisWidth })).toEqual({
      hiddenStart: 0,
      hiddenEnd: 0,
      leafCut: true,
    });
    expect(collapseCrumbs({ available: 70, widths: [15, 200], ellipsisWidth })).toEqual({
      hiddenStart: 0,
      hiddenEnd: 1,
      leafCut: true,
      foldDropped: true,
    });
  });

  it("does not flag a leaf that fits beside the fold (#6396)", () => {
    expect(collapseCrumbs({ available: 139, widths, ellipsisWidth }).leafCut).toBeUndefined();
  });

  it("collapses a path that overflows by under a pixel (#6387)", () => {
    // 200.4 of segments in a 200px row: folding beats a cut leaf.
    expect(
      collapseCrumbs({ available: 200, widths: [10, 40, 40, 60, 50.4], ellipsisWidth })
    ).not.toEqual({ hiddenStart: 0, hiddenEnd: 0 });
  });

  it("never shows a fold in a two-segment path", () => {
    // Too narrow for the root beside a minimum leaf: the leaf takes the row.
    expect(collapseCrumbs({ available: 10, widths: [10, 300], ellipsisWidth })).toEqual({
      hiddenStart: 0,
      hiddenEnd: 1,
      leafCut: true,
      foldDropped: true,
    });
    expect(collapseCrumbs({ available: 400, widths: [10, 300], ellipsisWidth })).toEqual({
      hiddenStart: 0,
      hiddenEnd: 0,
    });
  });
});

describe("sortNeedsMenu (#5832)", () => {
  const both = { modified: true, size: true };

  it("leaves sorting to the headers while every data column shows", () => {
    expect(sortNeedsMenu({ width: 400, columns: both, sortKey: "name" })).toBe(false);
    expect(sortNeedsMenu({ width: 320, columns: both, sortKey: "size" })).toBe(false);
    // No layout yet: every header is assumed visible.
    expect(sortNeedsMenu({ width: null, columns: both, sortKey: "modified" })).toBe(false);
  });

  it("offers the menu once a data column hides at this width", () => {
    expect(sortNeedsMenu({ width: 319, columns: both, sortKey: "name" })).toBe(true);
    expect(
      sortNeedsMenu({ width: 239, columns: { modified: false, size: true }, sortKey: "name" })
    ).toBe(true);
  });

  it("ignores a column the listing has no data for", () => {
    expect(
      sortNeedsMenu({ width: 300, columns: { modified: false, size: true }, sortKey: "name" })
    ).toBe(false);
  });

  it("offers the menu when the active sort's column is not shown at all", () => {
    expect(
      sortNeedsMenu({ width: 500, columns: { modified: false, size: true }, sortKey: "modified" })
    ).toBe(true);
  });

  it("mirrors the CSS container queries that hide the columns", () => {
    const css = readFileSync("app/src/components/Sidebar/FileBrowser.css", "utf8");
    for (const [col, min] of Object.entries(SORT_COLUMN_MIN_WIDTH)) {
      const query = new RegExp(
        `@container file-browser \\(max-width: ${min - 1}px\\) \\{[^@]*file-browser__col--${col}`
      );
      expect(css, col).toMatch(query);
    }
  });
});

describe("typeAheadAppend / typeAheadActive (#7175)", () => {
  it("grows the buffer within the window and starts over after it", () => {
    const state = { buffer: "", ts: 0 };
    expect(typeAheadAppend(state, "a", 10_000)).toBe("a");
    expect(typeAheadAppend(state, "b", 10_100)).toBe("ab");
    expect(typeAheadActive(state, 10_100 + TYPE_AHEAD_RESET_MS)).toBe(true);
    expect(typeAheadActive(state, 10_101 + TYPE_AHEAD_RESET_MS)).toBe(false);
    expect(typeAheadAppend(state, "c", 10_101 + TYPE_AHEAD_RESET_MS)).toBe("c");
  });

  it("is not active before anything was typed", () => {
    expect(typeAheadActive({ buffer: "", ts: 0 }, 0)).toBe(false);
  });
});
