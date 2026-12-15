// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  ICONS_DIR,
  MASTER_SVG,
  ICNS_ENTRIES,
  ICO_SIZES,
  ICON_COMPOSER_DIR,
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
  findStrayFiles,
  generateIconComposer,
  generateIcons,
  iconComposerColor,
  iconComposerLayers,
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
  // The drift gate: fails when app/src-tauri/icons/ no longer matches what the
  // generator makes from app/public/termihub.svg. Fix by regenerating:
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

describe("layered macOS 26 icon (icon.icon)", () => {
  const json = JSON.parse(
    generateIconComposer(master)[`${ICON_COMPOSER_DIR}/icon.json`].toString("utf8")
  );

  it("has one image per master layer, face on top", () => {
    const layers = json.groups.flatMap((g) => g.layers.map((l) => l["image-name"]));
    expect(layers).toEqual(["face.svg", "background.svg", "frame.svg"]);
    expect(json.groups[0].name).toBe("face");
    expect(json.groups[0].layers[0].glass).toBe(true);
    expect(json.groups[1].layers.every((l) => l.glass === false)).toBe(true);
  });

  it("fills in the background colour, so the tinted appearance can replace it", () => {
    expect(iconComposerColor("#1a1a2e")).toBe("srgb:0.10196,0.10196,0.18039,1.00000");
    expect(json.fill).toEqual({ solid: iconComposerColor("#1a1a2e") });
    expect(() => iconComposerColor("red")).toThrow();
  });

  it("keeps the face and background unchanged and the frame full-bleed", () => {
    const layers = iconComposerLayers(master);
    for (const svg of Object.values(layers)) {
      expect(svg).toContain('viewBox="8 8 496 496" width="1024" height="1024"');
    }
    expect(layers["face.svg"]).toContain(master.match(/<g id="face"[\s\S]*?<\/g>/)[0]);
    expect(layers["background.svg"]).toContain(master.match(/<rect id="background"[^>]*\/>/)[0]);
    expect(layers["frame.svg"]).toContain('<linearGradient id="borderGrad"');
    expect(layers["frame.svg"]).not.toMatch(/ r[xy]=/);
    // Full-bleed: the frame covers the corners as much as the edges (its two
    // gradients are semi-opaque, so alpha is the same, not 255).
    const { rgba, width } = decodePng(renderPng(layers["frame.svg"], 64));
    const alphaAt = (x, y) => rgba[(y * width + x) * 4 + 3];
    expect(alphaAt(32, 0)).toBeGreaterThan(200);
    expect(alphaAt(0, 0)).toBe(alphaAt(32, 0));
    expect(alphaAt(63, 63)).toBe(alphaAt(32, 0));
  });

  it("fails loudly when the master loses a layer", () => {
    expect(() => iconComposerLayers(master.replace('id="face"', 'id="mug"'))).toThrow(/face/);
  });

  it("detects drift and stray files", () => {
    const generated = generateIconComposer(master);
    const name = `${ICON_COMPOSER_DIR}/Assets/face.svg`;
    const drift = findDrift(generated, (n) => (n === name ? Buffer.from("<svg/>") : generated[n]));
    expect(drift).toEqual([`${name}: content differs`]);

    const dir = mkdtempSync(join(tmpdir(), "icon-composer-"));
    try {
      for (const [n, buf] of Object.entries(generated)) {
        mkdirSync(dirname(join(dir, n)), { recursive: true });
        writeFileSync(join(dir, n), buf);
      }
      expect(findStrayFiles(generated, dir)).toEqual([]);
      writeFileSync(join(dir, ICON_COMPOSER_DIR, "Assets", "old.png"), "x");
      expect(findStrayFiles(generated, dir)).toEqual([`${ICON_COMPOSER_DIR}/Assets/old.png`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is bundled on macOS only, after the icns fallback", () => {
    const conf = (name) => JSON.parse(readFileSync(join(ICONS_DIR, "..", name), "utf8"));
    const base = conf("tauri.conf.json").bundle.icon;
    const mac = conf("tauri.macos.conf.json").bundle.icon;
    // A directory in bundle.icon breaks the Linux and Windows bundlers, which
    // walk every entry; the macOS bundler stops at the first .icns.
    expect(base).not.toContain(`icons/${ICON_COMPOSER_DIR}`);
    expect(mac).toEqual([...base.filter((p) => !p.endsWith(".ico")), `icons/${ICON_COMPOSER_DIR}`]);
    expect(mac.indexOf("icons/icon.icns")).toBeLessThan(mac.indexOf(`icons/${ICON_COMPOSER_DIR}`));
  });
});
