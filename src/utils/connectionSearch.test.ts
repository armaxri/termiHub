import { describe, it, expect } from "vitest";
import {
  filterConnectionTree,
  connectionMatchesQuery,
  connectionMatchField,
  findMatchRange,
  matchCountLabel,
} from "./connectionSearch";
import type { SavedConnection, ConnectionFolder } from "@/types/connection";

function conn(
  id: string,
  name: string,
  opts: { folderId?: string | null; host?: string } = {}
): SavedConnection {
  return {
    id,
    name,
    folderId: opts.folderId ?? null,
    config: {
      type: opts.host ? "ssh" : "local",
      config: opts.host ? { host: opts.host } : {},
    } as SavedConnection["config"],
  };
}

function folder(id: string, name: string, parentId: string | null = null): ConnectionFolder {
  return { id, name, parentId, isExpanded: false };
}

describe("connectionMatchesQuery", () => {
  it("matches by name (case-insensitive)", () => {
    expect(connectionMatchesQuery(conn("c1", "Production DB"), "prod")).toBe(true);
    expect(connectionMatchesQuery(conn("c1", "Production DB"), "xyz")).toBe(false);
  });

  it("matches by description (#5757)", () => {
    const c = { ...conn("c1", "Box"), description: "Shop front" };
    expect(connectionMatchesQuery(c, "shop")).toBe(true);
    expect(connectionMatchesQuery(conn("c1", "Box"), "shop")).toBe(false);
  });

  it("matches by host", () => {
    expect(connectionMatchesQuery(conn("c1", "Box", { host: "10.0.0.5" }), "10.0.0")).toBe(true);
  });

  it("empty query matches everything", () => {
    expect(connectionMatchesQuery(conn("c1", "Anything"), "")).toBe(true);
  });

  it("matches by name ignoring diacritics (match-sorter normalization)", () => {
    expect(connectionMatchesQuery(conn("c1", "Café Server"), "cafe")).toBe(true);
    expect(connectionMatchesQuery(conn("c1", "São Paulo Box"), "sao")).toBe(true);
  });

  it("matches by host ignoring diacritics", () => {
    expect(connectionMatchesQuery(conn("c1", "Box", { host: "münchen.example" }), "munchen")).toBe(
      true
    );
  });

  it("keeps substring semantics: an unordered character set is not a match", () => {
    // "ws" would fuzzy-match "Web Server" only below the CONTAINS threshold;
    // like the previous `.includes()` check, it must not match here.
    expect(connectionMatchesQuery(conn("c1", "Web Server"), "ws")).toBe(false);
  });
});

describe("filterConnectionTree", () => {
  it("returns null for an empty query", () => {
    expect(filterConnectionTree("   ", [], [conn("c1", "A")])).toBeNull();
  });

  it("keeps only matching connections", () => {
    const filter = filterConnectionTree("web", [], [conn("c1", "web-1"), conn("c2", "db-1")]);
    expect(filter?.matchingConnectionIds.has("c1")).toBe(true);
    expect(filter?.matchingConnectionIds.has("c2")).toBe(false);
  });

  it("marks ancestor folders of matches as visible", () => {
    const folders = [folder("f1", "Servers"), folder("f2", "Prod", "f1")];
    const conns = [conn("c1", "web-1", { folderId: "f2" }), conn("c2", "db-1", { folderId: null })];
    const filter = filterConnectionTree("web", folders, conns);
    expect(filter?.visibleFolderIds.has("f1")).toBe(true);
    expect(filter?.visibleFolderIds.has("f2")).toBe(true);
  });

  it("hides folders with no matching descendants", () => {
    const folders = [folder("f1", "Servers"), folder("f2", "Empty")];
    const conns = [conn("c1", "web-1", { folderId: "f1" })];
    const filter = filterConnectionTree("web", folders, conns);
    expect(filter?.visibleFolderIds.has("f1")).toBe(true);
    expect(filter?.visibleFolderIds.has("f2")).toBe(false);
  });

  it("matches nothing for a non-matching query", () => {
    const filter = filterConnectionTree("zzz", [], [conn("c1", "web")]);
    expect(filter?.matchingConnectionIds.size).toBe(0);
    expect(filter?.visibleFolderIds.size).toBe(0);
  });
});

describe("filterConnectionTree: folder names (#6840)", () => {
  // Customer A
  //   Prod
  //     web-1, db-1
  //   staging-1
  // Customer B
  //   Prod
  //     web-2
  // Frankfurt (empty)
  const folders = [
    folder("a", "Customer A"),
    folder("a-prod", "Prod", "a"),
    folder("b", "Customer B"),
    folder("b-prod", "Prod", "b"),
    folder("fra", "Frankfurt"),
  ];
  const connections = [
    conn("web-1", "web-1", { folderId: "a-prod" }),
    conn("db-1", "db-1", { folderId: "a-prod" }),
    conn("staging-1", "staging-1", { folderId: "a" }),
    conn("web-2", "web-2", { folderId: "b-prod" }),
    conn("root", "Scratch"),
  ];

  it("shows a matching folder with all its contents, nested folders included", () => {
    const filter = filterConnectionTree("customer a", folders, connections)!;
    expect([...filter.matchedFolderIds]).toEqual(["a"]);
    expect([...filter.visibleFolderIds].sort()).toEqual(["a", "a-prod"]);
    expect([...filter.matchingConnectionIds].sort()).toEqual(["db-1", "staging-1", "web-1"]);
  });

  it("shows a matching nested folder and its ancestors, but not its siblings", () => {
    const filter = filterConnectionTree("prod", folders, connections)!;
    expect([...filter.matchedFolderIds].sort()).toEqual(["a-prod", "b-prod"]);
    expect([...filter.visibleFolderIds].sort()).toEqual(["a", "a-prod", "b", "b-prod"]);
    // staging-1 sits beside the matching folder, not inside it.
    expect([...filter.matchingConnectionIds].sort()).toEqual(["db-1", "web-1", "web-2"]);
  });

  it("counts both a matching folder and a matching folder inside it", () => {
    const nested = [folder("p", "Prod"), folder("pp", "Prod EU", "p")];
    const filter = filterConnectionTree("prod", nested, [conn("x", "x", { folderId: "pp" })])!;
    expect([...filter.matchedFolderIds].sort()).toEqual(["p", "pp"]);
    expect(filter.matchCount).toBe(2);
    expect(filter.matchingConnectionIds.has("x")).toBe(true);
  });

  it("shows an empty matching folder", () => {
    const filter = filterConnectionTree("frank", folders, connections)!;
    expect([...filter.visibleFolderIds]).toEqual(["fra"]);
    expect(filter.matchingConnectionIds.size).toBe(0);
    expect(filter.matchCount).toBe(1);
  });

  it("counts rows that matched on their own, not rows a folder revealed", () => {
    // "web" matches web-1 and web-2 directly; no folder name contains it.
    expect(filterConnectionTree("web", folders, connections)!.matchCount).toBe(2);
    // "customer" matches two folders; their five connections are only revealed.
    const filter = filterConnectionTree("customer", folders, connections)!;
    expect(filter.matchCount).toBe(2);
    expect(filter.matchingConnectionIds.size).toBe(4);
  });

  it("matches folder names ignoring case and diacritics", () => {
    const filter = filterConnectionTree("MUNCHEN", [folder("m", "München")], [])!;
    expect(filter.matchedFolderIds.has("m")).toBe(true);
  });
});

describe("findMatchRange (#6840)", () => {
  it("finds the match ignoring case", () => {
    expect(findMatchRange("Production DB", "db")).toEqual({ start: 11, end: 13 });
  });

  it("maps a diacritic-insensitive match back to the original text", () => {
    expect(findMatchRange("Café Server", "cafe")).toEqual({ start: 0, end: 4 });
    // Decomposed input: "e" + combining acute is two code units, one letter.
    expect(findMatchRange("Cafe\u0301 X", "cafe x")).toEqual({ start: 0, end: 7 });
  });

  it("returns null when there is no match or no query", () => {
    expect(findMatchRange("web", "db")).toBeNull();
    expect(findMatchRange("web", "  ")).toBeNull();
    expect(findMatchRange("", "web")).toBeNull();
  });
});

describe("connectionMatchField (#6840)", () => {
  it("prefers the name, then the description, then the host", () => {
    const c = { ...conn("c", "Shop", { host: "shop.example.com" }), description: "Shop front" };
    expect(connectionMatchField(c, "shop")).toBe("name");
    expect(connectionMatchField(c, "front")).toBe("description");
    expect(connectionMatchField(c, "example")).toBe("host");
    expect(connectionMatchField(c, "zzz")).toBeNull();
    expect(connectionMatchField(c, "")).toBeNull();
  });
});

describe("matchCountLabel (#6840)", () => {
  it("names the count", () => {
    expect(matchCountLabel(0)).toBe("No matches");
    expect(matchCountLabel(1)).toBe("1 match");
    expect(matchCountLabel(12)).toBe("12 matches");
  });
});
