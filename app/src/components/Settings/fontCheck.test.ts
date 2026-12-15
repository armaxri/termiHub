import { describe, it, expect } from "vitest";
import {
  createMeasuringProbe,
  cssFamily,
  fontWarnings,
  parseFontFamilyList,
  resolveFontSetting,
  type FontProbe,
} from "./fontCheck";
import {
  DEFAULT_FONT_FAMILY,
  DEFAULT_TERMINAL_FACE,
  terminalFontFamily,
} from "@/components/Terminal/terminalDefaults";

/** A probe that knows a fixed set of installed families and proportional ones. */
function fakeProbe(installed: string[], proportional: string[] = []): FontProbe {
  return {
    isAvailable: (f) => installed.includes(f),
    isMonospace: (f) => !proportional.includes(f),
  };
}

describe("parseFontFamilyList", () => {
  it("splits on commas and strips quotes", () => {
    expect(parseFontFamilyList(`'JetBrains Mono', "Fira Code", monospace`)).toEqual([
      "JetBrains Mono",
      "Fira Code",
      "monospace",
    ]);
  });

  it("keeps commas inside quotes and drops empty entries", () => {
    expect(parseFontFamilyList(`"Odd, Name" , ,Menlo,`)).toEqual(["Odd, Name", "Menlo"]);
  });

  it("returns nothing for an empty setting", () => {
    expect(parseFontFamilyList(undefined)).toEqual([]);
    expect(parseFontFamilyList("  ")).toEqual([]);
  });
});

describe("terminalFontFamily", () => {
  it("is the default chain for an empty setting", () => {
    expect(terminalFontFamily(undefined)).toBe(DEFAULT_FONT_FAMILY);
    expect(terminalFontFamily(" ")).toBe(DEFAULT_FONT_FAMILY);
  });

  it("follows a user list with the default chain", () => {
    expect(terminalFontFamily("'JetBrains Mono',")).toBe(
      `'JetBrains Mono', ${DEFAULT_FONT_FAMILY}`
    );
  });
});

describe("resolveFontSetting", () => {
  const bundled = [DEFAULT_TERMINAL_FACE];

  it("uses the bundled default face for an empty setting", () => {
    const r = resolveFontSetting(undefined, fakeProbe(bundled));
    expect(r).toEqual({
      requested: null,
      effective: DEFAULT_TERMINAL_FACE,
      requestedMissing: false,
      monospace: true,
    });
    expect(fontWarnings(r)).toEqual([]);
  });

  it("uses an installed requested font without warnings", () => {
    const r = resolveFontSetting("'JetBrains Mono'", fakeProbe(["JetBrains Mono", ...bundled]));
    expect(r.effective).toBe("JetBrains Mono");
    expect(fontWarnings(r)).toEqual([]);
  });

  it("names the bundled face when the requested font is missing", () => {
    const r = resolveFontSetting("JetBrains Mono", fakeProbe(bundled));
    expect(r.requestedMissing).toBe(true);
    expect(fontWarnings(r)).toEqual([
      `'JetBrains Mono' isn't installed — using '${DEFAULT_TERMINAL_FACE}'.`,
    ]);
  });

  it("names the next family in the user's own list when it is installed", () => {
    const r = resolveFontSetting("'JetBrains Mono', Menlo", fakeProbe(["Menlo", ...bundled]));
    expect(fontWarnings(r)).toEqual(["'JetBrains Mono' isn't installed — using 'Menlo'."]);
  });

  it("names the system monospace font when the user's list ends in it", () => {
    const r = resolveFontSetting("Nope, monospace", fakeProbe(bundled));
    expect(r.effective).toBe("monospace");
    expect(r.monospace).toBe(true);
    expect(fontWarnings(r)).toEqual(["'Nope' isn't installed — using the system monospace font."]);
  });

  it("warns when the effective font is proportional", () => {
    const r = resolveFontSetting("Arial", fakeProbe(["Arial", ...bundled], ["Arial"]));
    expect(r.monospace).toBe(false);
    expect(fontWarnings(r)).toEqual(["Not a monospace font — columns may not line up."]);
  });

  it("gives both warnings when a missing font falls back to a proportional one", () => {
    const r = resolveFontSetting("Nope, Arial", fakeProbe(["Arial", ...bundled], ["Arial"]));
    expect(fontWarnings(r)).toEqual([
      "'Nope' isn't installed — using 'Arial'.",
      "Not a monospace font — columns may not line up.",
    ]);
  });

  it("treats a generic serif as not monospace", () => {
    const r = resolveFontSetting("serif", fakeProbe(bundled));
    expect(r.effective).toBe("serif");
    expect(r.monospace).toBe(false);
  });
});

describe("cssFamily", () => {
  it("quotes names and leaves generics bare", () => {
    expect(cssFamily("Fira Code")).toBe('"Fira Code"');
    expect(cssFamily('A"B')).toBe('"A\\"B"');
    expect(cssFamily("monospace")).toBe("monospace");
  });
});

describe("createMeasuringProbe", () => {
  /**
   * A measurer where installed families have their own widths and a missing
   * family measures as the base it falls back to.
   */
  function measurer(widths: Record<string, { narrow: number; wide: number; sample: number }>) {
    const base = { monospace: 600, serif: 500, "sans-serif": 550 } as Record<string, number>;
    return (text: string, font: string): number => {
      const families = font.replace(/^\d+px /, "").split(", ");
      for (const f of families) {
        const name = f.replace(/^"|"$/g, "");
        const w = widths[name];
        if (w) {
          if (text.startsWith("iiii")) return w.narrow;
          if (text.startsWith("WWWW")) return w.wide;
          return w.sample;
        }
        if (name in base) {
          if (text.startsWith("iiii") || text.startsWith("WWWW")) return 430;
          return base[name];
        }
      }
      return 0;
    };
  }

  const widths = {
    Menlo: { narrow: 430, wide: 430, sample: 900 },
    Arial: { narrow: 160, wide: 670, sample: 800 },
  };

  it("detects an installed family by its width", () => {
    const probe = createMeasuringProbe(measurer(widths), () => new Set());
    expect(probe.isAvailable("Menlo")).toBe(true);
    expect(probe.isAvailable("Not Installed")).toBe(false);
  });

  it("counts a bundled @font-face family as available before it loads", () => {
    const probe = createMeasuringProbe(
      measurer(widths),
      () => new Set(["dejavusansm nerd font mono"])
    );
    expect(probe.isAvailable(DEFAULT_TERMINAL_FACE)).toBe(true);
  });

  it("compares narrow and wide glyph widths for monospace", () => {
    const probe = createMeasuringProbe(measurer(widths), () => new Set());
    expect(probe.isMonospace("Menlo")).toBe(true);
    expect(probe.isMonospace("Arial")).toBe(false);
  });
});
