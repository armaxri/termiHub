import { describe, it, expect } from "vitest";
import type { FontProbe } from "./fontCheck";
import { DEFAULT_TERMINAL_FACE } from "@/components/Terminal/terminalDefaults";
import {
  MONOSPACE_FONT_CANDIDATES,
  fontListFor,
  installedMonospaceFonts,
  pickedFont,
} from "./monospaceFonts";

/** A probe that knows a fixed set of installed families and proportional ones. */
function fakeProbe(installed: string[], proportional: string[] = []): FontProbe {
  return {
    isAvailable: (f) => installed.includes(f),
    isMonospace: (f) => !proportional.includes(f),
  };
}

describe("installedMonospaceFonts", () => {
  it("keeps only installed candidates, sorted by name", () => {
    const probe = fakeProbe(["Menlo", "Fira Code", "Consolas"]);
    expect(installedMonospaceFonts(probe)).toEqual(["Consolas", "Fira Code", "Menlo"]);
  });

  it("drops a candidate that renders proportionally", () => {
    const probe = fakeProbe(["Menlo", "Input Mono"], ["Input Mono"]);
    expect(installedMonospaceFonts(probe)).toEqual(["Menlo"]);
  });

  it("leaves out the bundled default face and duplicate names", () => {
    const probe = fakeProbe([DEFAULT_TERMINAL_FACE, "Hack"]);
    expect(installedMonospaceFonts(probe, [DEFAULT_TERMINAL_FACE, "Hack", "hack"])).toEqual([
      "Hack",
    ]);
  });

  it("returns nothing when none of the candidates is installed", () => {
    expect(installedMonospaceFonts(fakeProbe([]))).toEqual([]);
  });

  it("offers each platform's own terminal font", () => {
    for (const family of ["Menlo", "SF Mono", "Consolas", "Cascadia Mono", "DejaVu Sans Mono"]) {
      expect(MONOSPACE_FONT_CANDIDATES).toContain(family);
    }
  });
});

describe("fontListFor", () => {
  it("writes the family as a quoted CSS font list", () => {
    expect(fontListFor("JetBrains Mono")).toBe('"JetBrains Mono"');
  });
});

describe("pickedFont", () => {
  const fonts = ["Fira Code", "Menlo"];

  it("matches a single-family setting case-insensitively", () => {
    expect(pickedFont(`'fira code'`, fonts)).toBe("Fira Code");
  });

  it("treats a longer font list as the user's own", () => {
    expect(pickedFont(`'Fira Code', monospace`, fonts)).toBeUndefined();
  });

  it("is undefined for an empty setting or a family not in the list", () => {
    expect(pickedFont(undefined, fonts)).toBeUndefined();
    expect(pickedFont("Comic Mono", fonts)).toBeUndefined();
  });
});
