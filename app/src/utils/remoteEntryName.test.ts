import { describe, it, expect } from "vitest";
import vectors from "@/test/fixtures/entry-names/entry-name-vectors.json";
import { entryNameProblem, isWindowsReservedName } from "./remoteEntryName";

/**
 * The frontend mirror of the shared entry-name rule (#7293). The same vectors
 * drive `crates/core/src/files/entry_name_tests.rs`, so the two cannot drift.
 */
describe("entryNameProblem (#7293)", () => {
  it("matches every shared vector, for a POSIX and a Windows destination", () => {
    expect(vectors.vectors.length).toBeGreaterThan(20);
    for (const v of vectors.vectors) {
      expect(entryNameProblem(v.name, false), `posix: ${JSON.stringify(v.name)}`).toBe(v.posix);
      expect(entryNameProblem(v.name, true), `windows: ${JSON.stringify(v.name)}`).toBe(v.windows);
    }
  });

  it("knows the Windows device names, with an extension and in any case", () => {
    expect(isWindowsReservedName("prn.log")).toBe(true);
    expect(isWindowsReservedName("lpt³")).toBe(true);
    expect(isWindowsReservedName("printer")).toBe(false);
  });
});
