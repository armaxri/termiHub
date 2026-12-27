import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  COMPACT_EDITOR_BELOW_PX,
  EDITOR_NAV_WIDTH_PX,
  MIN_READABLE_FORM_WIDTH_PX,
  NARROW_FOOTER_MAX_PX,
  isCompactEditorWidth,
  isNarrowFooterWidth,
} from "./editorLayout";

const here = dirname(fileURLToPath(import.meta.url));
const variablesCss = readFileSync(join(here, "../../styles/variables.css"), "utf8");

describe("connection editor compact cut-off (#8765)", () => {
  it("keeps the form column readable while the side nav shows", () => {
    // The narrowest wide layout leaves the form column its readable width.
    const formColumn = COMPACT_EDITOR_BELOW_PX - EDITOR_NAV_WIDTH_PX - 2 * 16;
    expect(formColumn).toBeGreaterThanOrEqual(MIN_READABLE_FORM_WIDTH_PX);
    expect(MIN_READABLE_FORM_WIDTH_PX).toBeGreaterThanOrEqual(360);
  });

  it("goes compact below about 600 px", () => {
    expect(COMPACT_EDITOR_BELOW_PX).toBeGreaterThanOrEqual(570);
    expect(COMPACT_EDITOR_BELOW_PX).toBeLessThanOrEqual(610);
    expect(isCompactEditorWidth(488)).toBe(true);
    expect(isCompactEditorWidth(COMPACT_EDITOR_BELOW_PX - 1)).toBe(true);
    expect(isCompactEditorWidth(COMPACT_EDITOR_BELOW_PX)).toBe(false);
    expect(isCompactEditorWidth(716)).toBe(false);
  });

  it("keeps the wide layout until the editor is measured", () => {
    expect(isCompactEditorWidth(null)).toBe(false);
  });

  it("mirrors the side nav width token and the content padding token", () => {
    expect(variablesCss).toMatch(new RegExp(`--settings-nav-width:\\s*${EDITOR_NAV_WIDTH_PX}px`));
    expect(variablesCss).toMatch(/--spacing-lg:\s*16px/);
  });
});

describe("connection editor narrow footer (#6702, #9671)", () => {
  it("gives status lines their own row at 640 px and below", () => {
    expect(NARROW_FOOTER_MAX_PX).toBe(640);
    expect(isNarrowFooterWidth(640)).toBe(true);
    expect(isNarrowFooterWidth(488)).toBe(true);
    expect(isNarrowFooterWidth(641)).toBe(false);
  });

  it("keeps the one-row footer until the footer is measured", () => {
    expect(isNarrowFooterWidth(null)).toBe(false);
  });
});
