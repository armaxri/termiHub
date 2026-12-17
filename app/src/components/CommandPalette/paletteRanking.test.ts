import { describe, it, expect } from "vitest";
import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { PaletteEntry } from "./paletteEntry";
import { emptyQuerySections, isGoneTarget, searchSections } from "./paletteRanking";

function command(key: string, label: string, available = true): PaletteEntry {
  return { kind: "command", key, label, accelerator: null, available, aliases: [], run: () => {} };
}

function workspace(id: string, name: string): PaletteEntry {
  return {
    kind: "workspace",
    key: `workspace:${id}`,
    label: name,
    searchText: `Launch workspace: ${name}`,
    workspaceId: id,
  };
}

function setting(id: string, label: string): PaletteEntry {
  return {
    kind: "setting",
    key: `setting:${id}`,
    label,
    category: "general",
    page: "General",
    aliases: [],
  };
}

function tab(id: string, title: string): PaletteEntry {
  const place = { tab: { id }, title, where: "", current: false } as unknown as OpenTabPlace;
  return { kind: "tab", key: `tab:${id}`, label: title, aliases: [], place };
}

const keysOf = (entries: PaletteEntry[]) => entries.map((e) => e.key);

describe("emptyQuerySections (#6478, #6676)", () => {
  it("lists recent picks first, once, then the labelled parts in order", () => {
    const entries = [command("command:a", "Alpha"), workspace("w", "Lab"), tab("t", "bash")];
    const sections = emptyQuerySections(entries, ["workspace:w"]);
    expect(sections.map((s) => s.id)).toEqual(["recent", "tabs", "commands"]);
    expect(keysOf(sections[0].entries)).toEqual(["workspace:w"]);
  });

  it("puts entries that can run before those that cannot", () => {
    const entries = [command("command:off", "Off", false), command("command:on", "On")];
    const [commands] = emptyQuerySections(entries, []);
    expect(keysOf(commands.entries)).toEqual(["command:on", "command:off"]);
  });

  it("never lists settings without a search", () => {
    expect(emptyQuerySections([setting("s", "Font size")], [])).toEqual([]);
  });
});

describe("searchSections (#6675, #7930)", () => {
  it("lists matching settings in their own part after the ranked results", () => {
    const entries = [setting("s", "Font size"), command("command:f", "Font zoom in")];
    const sections = searchSections(entries, "font");
    expect(sections.map((s) => [s.id, s.label])).toEqual([
      ["results", null],
      ["settings", "Settings"],
    ]);
  });

  it("ranks a runnable entry and then an open tab above equal matches", () => {
    const entries = [
      command("command:x", "deploy", false),
      tab("t", "deploy"),
      command("command:y", "deploy"),
    ];
    const [results] = searchSections(entries, "deploy");
    expect(keysOf(results.entries)).toEqual(["tab:t", "command:y", "command:x"]);
  });

  it("finds a workspace by its verb phrase", () => {
    const [results] = searchSections([workspace("w", "Lab")], "launch workspace");
    expect(keysOf(results.entries)).toEqual(["workspace:w"]);
  });
});

describe("isGoneTarget (#6676)", () => {
  it("is true only for a stable key that no longer exists", () => {
    const live = new Set(["connection:a"]);
    expect(isGoneTarget("connection:a", live)).toBe(false);
    expect(isGoneTarget("connection:b", live)).toBe(true);
    expect(isGoneTarget("command:quit", live)).toBe(false);
  });
});
