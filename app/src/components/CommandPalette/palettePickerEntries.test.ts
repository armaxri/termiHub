import { describe, it, expect } from "vitest";
import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { SavedConnection } from "@/types/connection";
import type { AgentFavoriteCandidate } from "@/utils/connectionFavorites";
import { browseFilesEntries, favoritePickEntries, tabEntries } from "./palettePickerEntries";

function conn(id: string, name: string, favorite = false): SavedConnection {
  return {
    id,
    name,
    favorite,
    config: { type: "ssh", config: { host: `${id}.lan` } },
  } as unknown as SavedConnection;
}

function place(id: string, title: string, current = false, connectionId?: string): OpenTabPlace {
  return { tab: { id, connectionId }, title, where: "", current } as unknown as OpenTabPlace;
}

describe("tabEntries (#7930)", () => {
  it("lists the current tab last and finds a tab by its connection's name", () => {
    const entries = tabEntries(
      [place("a", "bash", true), place("b", "logs", false, "c1")],
      [conn("c1", "prod-web")]
    );
    expect(entries.map((e) => e.key)).toEqual(["tab:b", "tab:a"]);
    expect(entries[0]).toMatchObject({ kind: "tab", aliases: ["prod-web"] });
    expect(entries[1]).toMatchObject({ aliases: [] });
  });
});

describe("favoritePickEntries (#7230, #7237)", () => {
  it("lists starred connections first, agent connections with their agent", () => {
    const candidate = {
      key: "agent-1:def-1",
      agent: { id: "agent-1", name: "pi" },
      definitionId: "def-1",
      details: { name: "remote-shell" },
      starred: true,
    } as unknown as AgentFavoriteCandidate;
    const entries = favoritePickEntries([conn("a", "A"), conn("b", "B", true)], [candidate]);
    expect(entries.map((e) => e.key)).toEqual([
      "favorite:b",
      "favorite:agent-1:def-1",
      "favorite:a",
    ]);
    expect(entries[1]).toMatchObject({ kind: "agent-favorite", agentName: "pi" });
  });
});

describe("browseFilesEntries (#7099)", () => {
  it("keys each connection for the browse-files picker", () => {
    expect(browseFilesEntries([conn("a", "A")]).map((e) => e.key)).toEqual(["browse-files:a"]);
  });
});
