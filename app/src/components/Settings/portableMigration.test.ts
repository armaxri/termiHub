import { describe, it, expect } from "vitest";
import { labelsOf, migrationRows, summarizeLabels } from "./portableMigration";

const file = (name: string, label: string, present: boolean) => ({ name, label, present });

describe("migrationRows (#9837)", () => {
  it("offers what exists where it is copied from", () => {
    const rows = migrationRows(
      [file("connections.json", "Connections", true), file("macros.json", "Macros", false)],
      []
    );
    expect(rows.map((r) => [r.name, r.available])).toEqual([
      ["connections.json", true],
      ["macros.json", false],
    ]);
  });

  it("marks a file already at the destination as replaced, never as missing", () => {
    const rows = migrationRows(
      [file("connections.json", "Connections", true), file("settings.json", "Settings", true)],
      [file("connections.json", "Connections", true), file("settings.json", "Settings", false)]
    );
    expect(rows[0]).toEqual({
      name: "connections.json",
      label: "Connections",
      available: true,
      replaces: true,
    });
    expect(rows[1].available).toBe(true);
    expect(rows[1].replaces).toBe(false);
  });

  it("keeps the order and labels of the source listing", () => {
    const rows = migrationRows(
      [file("b.json", "B", true), file("a.json", "A", true)],
      [file("a.json", "A", true)]
    );
    expect(rows.map((r) => r.label)).toEqual(["B", "A"]);
  });
});

describe("summarizeLabels", () => {
  it("says it in plain words", () => {
    expect(summarizeLabels([])).toBe("nothing");
    expect(summarizeLabels(["Connections"])).toBe("Connections");
    expect(summarizeLabels(["Connections", "Settings"])).toBe("Connections and Settings");
    expect(summarizeLabels(["A", "B", "C"])).toBe("A, B and C");
    expect(summarizeLabels(["A", "B", "C", "D", "E", "F"])).toBe("A, B and 4 more");
  });
});

describe("labelsOf", () => {
  it("returns the labels of the chosen files in row order", () => {
    const rows = migrationRows(
      [file("a.json", "A", true), file("b.json", "B", true), file("c.json", "C", true)],
      []
    );
    expect(labelsOf(rows, ["c.json", "a.json"])).toEqual(["A", "C"]);
  });
});
