import { describe, expect, it } from "vitest";
import type { ImportedEntry } from "@/services/automationFileIo";
import type { Automation } from "@/types/generated/Automation";
import { importCopiesSummary, importEntryNotes } from "./AutomationImportDialog";

function entry(over: Partial<ImportedEntry> = {}): ImportedEntry {
  return {
    automation: { id: "a", name: "Helper" } as Automation,
    leftOut: [],
    triggersOff: [],
    localProcess: true,
    removedScriptPaths: [],
    outside: [],
    ...over,
  };
}

describe("importEntryNotes: a local program (live product run, #5518)", () => {
  it("points at the experimental switch while it is off", () => {
    expect(importEntryNotes(entry(), { experimental: false, localPrograms: false })).toEqual([
      "Runs a program on this computer: not until you turn on Settings ▸ General ▸ Allow experimental features and allow the program.",
    ]);
  });

  it("points at the local-programs switch once experimental features are on", () => {
    const [note] = importEntryNotes(entry(), { experimental: true, localPrograms: false });
    expect(note).toBe(
      "Runs a program on this computer: not until you turn on Settings ▸ Local programs ▸ Allow automations to run local programs."
    );
  });

  it("does not send the user to switches that are already on", () => {
    const [note] = importEntryNotes(entry(), { experimental: true, localPrograms: true });
    expect(note).toBe(
      "Runs a program on this computer: termiHub asks you before it runs the program."
    );
    expect(note).not.toContain("turn on");
  });

  it("says nothing about programs for an automation without one", () => {
    expect(
      importEntryNotes(entry({ localProcess: false }), {
        experimental: false,
        localPrograms: false,
      })
    ).toEqual([]);
  });
});

describe("importCopiesSummary: automations that already existed (#6213)", () => {
  const copy = (name: string) =>
    entry({
      automation: { id: name, name: `${name} (imported)` } as Automation,
      localProcess: false,
      renamedFrom: name,
    });

  it("says nothing when every name was free", () => {
    expect(importCopiesSummary([entry({ localProcess: false })])).toBeNull();
  });

  it("counts the copies and says why, one", () => {
    expect(importCopiesSummary([copy("Deploy"), entry({ localProcess: false })])).toBe(
      "1 already existed, so it was added as a copy with “(imported)” in its name. " +
        "Your automations were not changed."
    );
  });

  it("counts the copies and says why, several", () => {
    expect(importCopiesSummary([copy("Deploy"), copy("Login")])).toBe(
      "2 already existed, so they were added as copies with “(imported)” in their names. " +
        "Your automations were not changed."
    );
  });
});

describe("what became of the names that exist (#6224)", () => {
  const off = { experimental: true, localPrograms: true };

  it("says that a step runs the library's automation in place of a skipped one", () => {
    const notes = importEntryNotes(entry({ localProcess: false, runsKept: ["Backup"] }), off);
    expect(notes).toEqual(["Runs “Backup” of your library: the one in the file was skipped."]);
  });

  it("counts replaced and skipped ones, and says the library changed", () => {
    expect(importCopiesSummary([entry({ replaced: true }), entry({ replaced: true })], ["X"])).toBe(
      "2 replaced the automations of those names in your library. 1 was skipped."
    );
    expect(importCopiesSummary([], ["X", "Y"])).toBe(
      "2 were skipped. Your automations were not changed."
    );
  });
});
