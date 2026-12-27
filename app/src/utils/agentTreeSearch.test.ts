import { describe, it, expect } from "vitest";
import {
  agentTreeHasMatch,
  filterAgentTree,
  agentDefinitionMatchesQuery,
  agentNameMatchesQuery,
  agentTreeMatchNames,
} from "./agentTreeSearch";
import type { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";

function def(id: string, name: string, folderId: string | null = null): AgentDefinitionInfo {
  return { id, name, sessionType: "shell", config: {}, persistent: false, folderId };
}

function folder(id: string, name: string, parentId: string | null = null): AgentFolderInfo {
  return { id, name, parentId, isExpanded: false };
}

describe("agentDefinitionMatchesQuery", () => {
  it("matches everything on an empty query", () => {
    expect(agentDefinitionMatchesQuery(def("d1", "Anything"), "")).toBe(true);
  });

  it("matches by (case-insensitive) name substring", () => {
    expect(agentDefinitionMatchesQuery(def("d1", "Web Server"), "web")).toBe(true);
    expect(agentDefinitionMatchesQuery(def("d1", "Web Server"), "db")).toBe(false);
  });

  it("matches by name ignoring diacritics (match-sorter normalization)", () => {
    expect(agentDefinitionMatchesQuery(def("d1", "Café Runner"), "cafe")).toBe(true);
  });

  it("keeps substring semantics: an unordered character set is not a match", () => {
    expect(agentDefinitionMatchesQuery(def("d1", "Web Server"), "ws")).toBe(false);
  });

  it("matches the definition's description too (#5769)", () => {
    const described = { ...def("d1", "Bench"), description: "Lab bench console" };
    expect(agentDefinitionMatchesQuery(described, "console")).toBe(true);
    expect(agentDefinitionMatchesQuery(described, "rack")).toBe(false);
    expect(agentDefinitionMatchesQuery(def("d2", "Bench"), "console")).toBe(false);
  });
});

describe("agentNameMatchesQuery", () => {
  it("matches the agent's description too (#5770)", () => {
    expect(agentNameMatchesQuery("Build box", "lab", "Lab bench")).toBe(true);
    expect(agentNameMatchesQuery("Build box", "lab")).toBe(false);
  });

  it("matches everything on an empty query", () => {
    expect(agentNameMatchesQuery("Dev Agent (dev0)", "")).toBe(true);
  });

  it("matches by (case-insensitive) name substring", () => {
    expect(agentNameMatchesQuery("Dev Agent (dev0)", "dev0")).toBe(true);
    expect(agentNameMatchesQuery("Dev Agent (dev0)", "prod")).toBe(false);
  });

  it("matches ignoring diacritics", () => {
    expect(agentNameMatchesQuery("Zürich Agent", "zurich")).toBe(true);
  });
});

describe("filterAgentTree", () => {
  it("returns null for an empty query", () => {
    expect(filterAgentTree("  ", [], [])).toBeNull();
  });

  it("keeps only matching definitions and their ancestor folders", () => {
    const folders = [folder("f1", "Prod"), folder("f2", "Nested", "f1")];
    const definitions = [
      def("d1", "web-01", "f2"),
      def("d2", "db-01", "f2"),
      def("d3", "root-web", null),
    ];
    const result = filterAgentTree("web", folders, definitions);
    expect(result).not.toBeNull();
    expect([...result!.matchingDefinitionIds].sort()).toEqual(["d1", "d3"]);
    // f2 holds a match, f1 is its ancestor — both visible; no unrelated folders.
    expect([...result!.visibleFolderIds].sort()).toEqual(["f1", "f2"]);
  });

  it("marks no folders visible when only a root definition matches", () => {
    const folders = [folder("f1", "Prod")];
    const definitions = [def("d1", "web-01", null), def("d2", "db-01", "f1")];
    const result = filterAgentTree("web", folders, definitions);
    expect([...result!.matchingDefinitionIds]).toEqual(["d1"]);
    expect(result!.visibleFolderIds.size).toBe(0);
  });

  it("a matching folder name shows its whole subtree, nested folders included (#6848)", () => {
    const folders = [
      folder("f1", "Production"),
      folder("f2", "Databases", "f1"),
      folder("f3", "Replicas", "f2"),
      folder("f4", "Staging"),
    ];
    const definitions = [
      def("d1", "web-01", "f2"),
      def("d2", "db-01", "f3"),
      def("d3", "root-shell", null),
      def("d4", "stage-web", "f4"),
    ];
    const result = filterAgentTree("databases", folders, definitions)!;
    expect([...result.matchedFolderIds]).toEqual(["f2"]);
    // The match itself, its ancestor and everything under it.
    expect([...result.visibleFolderIds].sort()).toEqual(["f1", "f2", "f3"]);
    expect([...result.matchingDefinitionIds].sort()).toEqual(["d1", "d2"]);
    // Only the folder matched on its own; its contents are revealed, not counted.
    expect(result.matchCount).toBe(1);
    expect(agentTreeHasMatch(result)).toBe(true);
  });

  it("counts nested matching folders and own-matching definitions (#6848)", () => {
    const folders = [folder("f1", "Lab"), folder("f2", "Lab bench", "f1"), folder("f3", "Other")];
    const definitions = [def("d1", "lab console", "f2"), def("d2", "shell", "f3")];
    const result = filterAgentTree("lab", folders, definitions)!;
    expect([...result.matchedFolderIds].sort()).toEqual(["f1", "f2"]);
    expect([...result.visibleFolderIds].sort()).toEqual(["f1", "f2"]);
    expect([...result.matchingDefinitionIds]).toEqual(["d1"]);
    // Two folders plus the definition whose own name matches.
    expect(result.matchCount).toBe(3);
  });

  it("matches a folder name case- and diacritic-insensitively (#6848)", () => {
    const result = filterAgentTree("zurich", [folder("f1", "Zürich racks")], [])!;
    expect([...result.matchedFolderIds]).toEqual(["f1"]);
    expect([...result.visibleFolderIds]).toEqual(["f1"]);
    expect(result.matchCount).toBe(1);
    // An empty matching folder still counts as a match.
    expect(agentTreeHasMatch(result)).toBe(true);
  });

  it("reports no match when neither folders nor definitions match", () => {
    const result = filterAgentTree("zzz", [folder("f1", "Prod")], [def("d1", "web", "f1")]);
    expect(result!.matchCount).toBe(0);
    expect(agentTreeHasMatch(result)).toBe(false);
    expect(agentTreeHasMatch(null)).toBe(false);
  });
});

describe("agentTreeMatchNames (#9468)", () => {
  it("names one row per counted match: matched folders, then own-matching definitions", () => {
    const folders = [folder("f1", "web racks"), folder("f2", "Other")];
    const defs = [
      def("d1", "inside", "f1"),
      def("d2", "web prod", "f2"),
      def("d3", "db"),
      def("d4", "web dev"),
    ];
    const filter = filterAgentTree("web", folders, defs)!;
    const names = agentTreeMatchNames(filter, folders, defs);
    // "inside" shows only because its folder matched, so it is not counted.
    expect(names).toEqual(["web racks", "web prod", "web dev"]);
    expect(names).toHaveLength(filter.matchCount);
  });
});
