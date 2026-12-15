import { describe, it, expect } from "vitest";
import type { ConnectionFolder, MobaxtermSession, SavedConnection } from "@/types/connection";
import {
  buildMobaxtermImportPlan,
  folderLabel,
  folderPathId,
  isImportable,
  presentImportSessions,
} from "./mobaxtermImport";

function session(overrides: Partial<MobaxtermSession>): MobaxtermSession {
  return {
    key: "moba-0",
    name: "Lab router",
    folderPath: [],
    sessionType: "SSH",
    target: "netops@10.0.0.1",
    connectionType: "ssh",
    settings: { host: "10.0.0.1", port: 22, username: "netops", authMethod: "password" },
    notes: [],
    ...overrides,
  };
}

const SKIPPED = session({
  key: "moba-9",
  name: "Docs",
  sessionType: "Browser",
  connectionType: undefined,
  settings: undefined,
  skipReason: "termiHub has no Browser connection type.",
});

describe("isImportable", () => {
  it("accepts sessions with a type and settings and rejects skipped ones", () => {
    expect(isImportable(session({}))).toBe(true);
    expect(isImportable(SKIPPED)).toBe(false);
  });
});

describe("folderPathId", () => {
  it("mirrors the backend path-based folder id", () => {
    expect(folderPathId(null, "Lab")).toBe("Lab");
    expect(folderPathId("Lab", "Switches")).toBe("Lab/Switches");
    expect(folderPathId(null, "a/b 100%")).toBe("a%2Fb 100%25");
  });
});

describe("folderLabel", () => {
  it("joins levels and is empty for the root", () => {
    expect(folderLabel(["Lab", "Switches"])).toBe("Lab / Switches");
    expect(folderLabel([])).toBe("");
  });
});

describe("buildMobaxtermImportPlan", () => {
  it("creates connections at the target root with their settings and type", () => {
    const plan = buildMobaxtermImportPlan([session({})], null, [], []);
    expect(plan.folders).toEqual([]);
    expect(plan.connections).toHaveLength(1);
    const [conn] = plan.connections;
    expect(conn.name).toBe("Lab router");
    expect(conn.folderId).toBeNull();
    expect(conn.config).toEqual({
      type: "ssh",
      config: { host: "10.0.0.1", port: 22, username: "netops", authMethod: "password" },
    });
  });

  it("carries MobaXterm terminal appearance onto the connection's terminal options", () => {
    const terminalOptions = { fontSize: 16, cursorStyle: "bar" as const, cursorBlink: true };
    const plan = buildMobaxtermImportPlan([session({ terminalOptions })], null, [], []);
    expect(plan.connections[0].terminalOptions).toEqual(terminalOptions);
    expect(plan.connections[0].terminalOptions).not.toBe(terminalOptions);
  });

  it("leaves terminal options unset when the session has none", () => {
    const plan = buildMobaxtermImportPlan([session({})], null, [], []);
    expect(plan.connections[0]).not.toHaveProperty("terminalOptions");
  });

  it("recreates nested folders once, parents first, under the target folder", () => {
    const target: ConnectionFolder = {
      id: "Imported",
      name: "Imported",
      parentId: null,
      isExpanded: true,
    };
    const plan = buildMobaxtermImportPlan(
      [
        session({ key: "a", name: "sw1", folderPath: ["Lab", "Switches"] }),
        session({ key: "b", name: "sw2", folderPath: ["Lab", "Switches"] }),
        session({ key: "c", name: "srv", folderPath: ["Lab"] }),
      ],
      "Imported",
      [target],
      []
    );
    expect(plan.folders.map((f) => [f.id, f.parentId])).toEqual([
      ["Imported/Lab", "Imported"],
      ["Imported/Lab/Switches", "Imported/Lab"],
    ]);
    expect(plan.connections.map((c) => c.folderId)).toEqual([
      "Imported/Lab/Switches",
      "Imported/Lab/Switches",
      "Imported/Lab",
    ]);
  });

  it("reuses an existing folder with the same name and parent", () => {
    const existing: ConnectionFolder = {
      id: "Lab",
      name: "Lab",
      parentId: null,
      isExpanded: false,
    };
    const plan = buildMobaxtermImportPlan([session({ folderPath: ["Lab"] })], null, [existing], []);
    expect(plan.folders).toEqual([]);
    expect(plan.connections[0].folderId).toBe("Lab");
  });

  it("makes names unique per folder against existing and same-batch names", () => {
    const existing: SavedConnection[] = [
      { id: "Lab router", name: "Lab router", folderId: null, config: { type: "ssh", config: {} } },
    ];
    const plan = buildMobaxtermImportPlan(
      [
        session({ key: "a" }),
        session({ key: "b" }),
        session({ key: "c", folderPath: ["Elsewhere"] }),
      ],
      null,
      [],
      existing
    );
    expect(plan.connections.map((c) => c.name)).toEqual([
      "Lab router (2)",
      "Lab router (3)",
      "Lab router",
    ]);
  });

  it("ignores skipped sessions and gives every connection a distinct id", () => {
    const plan = buildMobaxtermImportPlan(
      [session({ key: "a" }), SKIPPED, session({ key: "b", name: "Other" })],
      null,
      [],
      []
    );
    expect(plan.connections.map((c) => c.name)).toEqual(["Lab router", "Other"]);
    expect(new Set(plan.connections.map((c) => c.id)).size).toBe(2);
  });

  it("copies settings so the plan does not alias the preview", () => {
    const s = session({});
    const plan = buildMobaxtermImportPlan([s], null, [], []);
    expect(plan.connections[0].config.config).not.toBe(s.settings);
  });
});

describe("presentImportSessions (#6812)", () => {
  const existing = (folderId: string | null, name = "Lab router"): SavedConnection => ({
    id: `${folderId ?? ""}/${name}`,
    name,
    folderId,
    config: { type: "ssh", config: { host: "10.0.0.1", port: 22, username: "netops" } },
  });
  const LAB: ConnectionFolder = { id: "Lab", name: "Lab", parentId: null, isExpanded: true };

  it("marks a session already in the folder it would land in", () => {
    const present = presentImportSessions([session({})], null, [], [existing(null)]);
    expect([...present]).toEqual(["moba-0"]);
  });

  it("resolves MobaXterm's folder path under the target folder", () => {
    const inLab = session({ folderPath: ["Lab"] });
    expect([...presentImportSessions([inLab], null, [LAB], [existing("Lab")])]).toEqual(["moba-0"]);
    // The same session at the root is not the one in Lab.
    expect(presentImportSessions([session({})], null, [LAB], [existing("Lab")]).size).toBe(0);
  });

  it("never marks a session whose folder the import would create", () => {
    const inNew = session({ folderPath: ["New"] });
    expect(presentImportSessions([inNew], null, [], [existing(null)]).size).toBe(0);
  });

  it("ignores skipped sessions", () => {
    expect(presentImportSessions([SKIPPED], null, [], [existing(null, "Docs")]).size).toBe(0);
  });

  it("skips present sessions by default, and copies them when ticked", () => {
    const sessions = [
      session({}),
      session({ key: "moba-1", name: "New box", settings: { host: "10.9.9.9" } }),
    ];
    const existingConns = [existing(null)];
    const present = presentImportSessions(sessions, null, [], existingConns);
    // Default: the present one is left out, so nothing is duplicated.
    const skip = buildMobaxtermImportPlan(
      sessions.filter((s) => !present.has(s.key)),
      null,
      [],
      existingConns
    );
    expect(skip.connections.map((c) => c.name)).toEqual(["New box"]);
    // Import again as a copy: the present one gets the ` (2)` name.
    const copy = buildMobaxtermImportPlan(sessions, null, [], existingConns);
    expect(copy.connections.map((c) => c.name)).toEqual(["Lab router (2)", "New box"]);
  });
});
