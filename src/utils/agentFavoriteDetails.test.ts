/**
 * The kept look of starred agent connections (#7237): what is kept, and how
 * an agent's favorites are brought in line once it reports its definitions.
 */
import { describe, it, expect } from "vitest";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import { favoriteDetailsOf, reconcileAgentFavorites } from "./agentFavoriteDetails";

function def(id: string, extra: Partial<AgentDefinitionInfo> = {}): AgentDefinitionInfo {
  return {
    id,
    name: `def ${id}`,
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
    ...extra,
  };
}

const look = (id: string) => ({ name: `def ${id}`, sessionType: "shell" });

describe("favoriteDetailsOf", () => {
  it("keeps the name, type, shell and icon, and nothing unset", () => {
    expect(
      favoriteDetailsOf(
        def("d1", {
          sessionType: "shell",
          config: { shell: "pwsh", host: "secret-free" },
          icon: "terminal",
          iconColor: "#112233",
          iconEmoji: "🐚",
          description: "not kept",
        })
      )
    ).toEqual({
      name: "def d1",
      sessionType: "shell",
      shell: "pwsh",
      icon: "terminal",
      iconColor: "#112233",
      iconEmoji: "🐚",
    });
    expect(favoriteDetailsOf(def("d2", { sessionType: "serial", config: { shell: 3 } }))).toEqual({
      name: "def d2",
      sessionType: "serial",
    });
  });
});

describe("reconcileAgentFavorites", () => {
  it("changes nothing while the kept looks match", () => {
    expect(
      reconcileAgentFavorites(
        { favoriteConnections: ["d1"], favoriteConnectionDetails: { d1: look("d1") } },
        [def("d1"), def("d2")]
      )
    ).toBeNull();
    expect(reconcileAgentFavorites({}, [def("d1")])).toBeNull();
  });

  it("drops a starred id the agent no longer has", () => {
    expect(
      reconcileAgentFavorites(
        {
          favoriteConnections: ["gone", "d1"],
          favoriteConnectionDetails: { gone: look("gone"), d1: look("d1") },
        },
        [def("d1")]
      )
    ).toEqual({ favoriteConnections: ["d1"], favoriteConnectionDetails: { d1: look("d1") } });
  });

  it("refreshes a kept look after a rename and fills a missing one", () => {
    expect(
      reconcileAgentFavorites(
        { favoriteConnections: ["d1", "d2"], favoriteConnectionDetails: { d1: look("d1") } },
        [def("d1", { name: "renamed" }), def("d2")]
      )
    ).toEqual({
      favoriteConnections: ["d1", "d2"],
      favoriteConnectionDetails: {
        d1: { name: "renamed", sessionType: "shell" },
        d2: look("d2"),
      },
    });
  });

  it("drops a kept look whose id is not starred", () => {
    expect(
      reconcileAgentFavorites(
        { favoriteConnections: [], favoriteConnectionDetails: { d1: look("d1") } },
        [def("d1")]
      )
    ).toEqual({ favoriteConnections: [], favoriteConnectionDetails: {} });
  });
});
