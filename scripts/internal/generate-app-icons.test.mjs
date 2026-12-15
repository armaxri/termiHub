// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  ICONS_DIR,
  MASTER_SVG,
  ICNS_ENTRIES,
  ICO_SIZES,
  boldenFace,
  buildIcns,
  buildIco,
  compareImages,
  decodeArgb,
  decodeIconFile,
  decodePng,
  encodeArgb,
  faceOutlineUnits,
  findDrift,
  generateIcons,
  macosSvg,
  parseIcns,
  parseIco,
  renderPng,
} from "./generate-app-icons.mjs";

const master = readFileSync(MASTER_SVG, "utf8");
const readCommitted = (name) => readFileSync(join(ICONS_DIR, name));

describe("master SVG", () => {
  it("has no font-dependent text", () => {
    expect(master).not.toMatch(/<text\b/);
    expect(master).not.toMatch(/font-family/);
  });

  it("keeps the layer ids the generator styles", () => {
    for (const id of ["frame", "background", "face"]) {
      expect(master).toContain(`id="${id}"`);
    }
  });
});

describe("committed icons", () => {
  // The drift gate: fails when src-tauri/icons/ no longer matches what the
  // generator makes from public/termihub.svg. Fix by regenerating:
  //   node scripts/internal/generate-app-icons.mjs
  it("match the generator output", () => {
    expect(findDrift(generateIcons(master), readCommitted)).toEqual([]);
  }, 60_000);

  it("detects a changed master", () => {
    const changed = master.replace('fill="#1a1a2e"', 'fill="#5a1a2e"');
    const drift = findDrift(generateIcons(changed), readCommitted);
    expect(drift.length).toBeGreaterThan(0);
  }, 60_000);
});

describe("small-size tuning", () => {
  it("outlines the face only at 32 px and below", () => {
    expect(faceOutlineUnits(16)).toBeGreaterThan(faceOutlineUnits(32));
    expect(faceOutlineUnits(32)).toBeGreaterThan(0);
    expect(faceOutlineUnits(33)).toBe(0);
    expect(boldenFace(master, 0)).toBe(master);
    expect(boldenFace(master, 7)).toContain('stroke-width="7"');
  });
});

describe("macOS grid", () => {
  it("keeps a transparent margin around the 824/1024 body", () => {
    const { rgba, width } = decodePng(renderPng(macosSvg(master), 1024));
    const alphaAt = (x, y) => rgba[(y * width + x) * 4 + 3];
    expect(alphaAt(512, 40)).toBe(0); // above the body
    expect(alphaAt(40, 512)).toBe(0); // left of the body
    expect(alphaAt(512, 512)).toBe(255); // centre of the body
  });
});

describe("containers", () => {
  it("round-trips ARGB icns images", () => {
    const png = renderPng(master, 16);
    const img = decodeArgb(encodeArgb(png), 16);
    expect(compareImages(img, decodePng(png))).toBeNull();
  });

  it("writes the icns and ico entries the bundle expects", () => {
    const files = generateIcons(master);
    expect(parseIcns(files["icon.icns"]).map(([t]) => t)).toEqual(ICNS_ENTRIES.map(([t]) => t));
    expect(parseIco(files["icon.ico"]).map(([s]) => s)).toEqual(ICO_SIZES);
    for (const [label, img] of decodeIconFile("icon.icns", files["icon.icns"])) {
      const px = ICNS_ENTRIES.find(([t]) => label.endsWith(t))[1];
      expect(img.width).toBe(px);
    }
  }, 60_000);

  it("builds minimal containers", () => {
    const png = renderPng(master, 16);
    expect(parseIcns(buildIcns([["ic04", Buffer.from("x")]]))).toEqual([
      ["ic04", Buffer.from("x")],
    ]);
    expect(parseIco(buildIco([[256, png]]))[0][0]).toBe(256);
  });
});
