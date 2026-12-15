#!/usr/bin/env node
/**
 * Generate every app icon in app/src-tauri/icons/ from the master SVG (#7576).
 *
 *   node scripts/internal/generate-app-icons.mjs           # write the icons
 *   node scripts/internal/generate-app-icons.mjs --check   # fail on drift
 *
 * The master is app/public/termihub.svg (also the favicon). It has no text, so the
 * rendering needs no fonts. resvg rasterises it the same way on every OS.
 *
 * - Windows and Linux icons are full-bleed (the master fills the canvas).
 * - icon.icns uses the macOS grid: the body is 824 of 1024 px, centred, with a
 *   soft drop shadow, as in Apple's app icon template.
 * - At 32 px and below, #face gets an outline in its own colour, so the eyes
 *   and the smile stay legible. The shapes are unchanged.
 * - icon.icon/ is the layered macOS 26 icon (Icon Composer format): the
 *   master's #frame, #background and #face as separate SVG layers plus an
 *   icon.json. The Tauri bundler compiles it with actool into Assets.car and
 *   sets CFBundleIconName (app/src-tauri/tauri.macos.conf.json lists it), so macOS
 *   26 can draw the dark, tinted and clear variants; icon.icns stays the icon
 *   of older macOS.
 *
 * `--check` renders everything in memory and compares the decoded pixels with
 * the committed files. Small antialiasing differences between CPUs are
 * tolerated; a changed shape, colour or size is not. The text files of
 * icon.icon/ must match byte for byte, and it must hold no other file.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { Resvg } from "@resvg/resvg-js";
import { isMainModule } from "./is-main-module.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MASTER_SVG = join(ROOT, "app", "public", "termihub.svg");
export const ICONS_DIR = join(ROOT, "app", "src-tauri", "icons");

/** Full-bleed PNGs: file name -> pixel size. */
export const PNG_OUTPUTS = {
  "32x32.png": 32,
  "128x128.png": 128,
  "128x128@2x.png": 256,
  "icon.png": 512,
  "Square30x30Logo.png": 30,
  "Square44x44Logo.png": 44,
  "Square71x71Logo.png": 71,
  "Square89x89Logo.png": 89,
  "Square107x107Logo.png": 107,
  "Square142x142Logo.png": 142,
  "Square150x150Logo.png": 150,
  "Square284x284Logo.png": 284,
  "Square310x310Logo.png": 310,
  "StoreLogo.png": 50,
};

/** Images inside icon.ico (PNG-compressed, Windows Vista and later). */
export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

/**
 * Entries inside icon.icns: OSType, pixel size, encoding. ic04/ic05 are the
 * 16/32 px ARGB images; the rest are PNG.
 */
export const ICNS_ENTRIES = [
  ["ic04", 16, "argb"],
  ["ic05", 32, "argb"],
  ["ic11", 32, "png"],
  ["ic12", 64, "png"],
  ["ic07", 128, "png"],
  ["ic08", 256, "png"],
  ["ic13", 256, "png"],
  ["ic09", 512, "png"],
  ["ic14", 512, "png"],
  ["ic10", 1024, "png"],
];

/** macOS grid: an 824 px body on a 1024 px canvas (Apple's app icon template). */
export const MACOS_BODY_RATIO = 824 / 1024;

/**
 * Outline width for #face, in master units (the master is 512 wide), for a
 * given rendered body size in pixels. Zero above 32 px: large sizes render the
 * master unchanged.
 */
export function faceOutlineUnits(bodyPx) {
  if (bodyPx <= 16) return 12;
  if (bodyPx <= 24) return 9;
  if (bodyPx <= 32) return 7;
  return 0;
}

/** Strip the outer <svg> element; returns the inner markup and the viewBox. */
function splitSvg(svg) {
  const open = svg.match(/<svg\b[^>]*>/);
  if (!open) throw new Error("master SVG has no <svg> element");
  const viewBox = open[0].match(/viewBox="([^"]+)"/);
  if (!viewBox) throw new Error("master SVG has no viewBox");
  const [, , w, h] = viewBox[1]
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const inner = svg.slice(open.index + open[0].length, svg.lastIndexOf("</svg>"));
  return { inner, width: w, height: h };
}

/** Give #face an outline of `units` in its own fill colour. */
export function boldenFace(svg, units) {
  if (units <= 0) return svg;
  const re = /<g id="face" fill="([^"]+)"/;
  const m = svg.match(re);
  if (!m) throw new Error('master SVG has no <g id="face" fill="...">');
  return svg.replace(
    re,
    `<g id="face" fill="${m[1]}" stroke="${m[1]}" stroke-width="${units}" stroke-linejoin="round"`
  );
}

/** The macOS-grid variant: master scaled into the 824/1024 body, with a shadow. */
export function macosSvg(master) {
  const { inner, width } = splitSvg(master);
  const body = 1024 * MACOS_BODY_RATIO;
  const offset = (1024 - body) / 2;
  const scale = body / width;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">',
    "<defs>",
    '<filter id="macos-shadow" x="-10%" y="-10%" width="120%" height="130%">',
    '<feDropShadow dx="0" dy="10" stdDeviation="10" flood-color="#000000" flood-opacity="0.3"/>',
    "</filter>",
    "</defs>",
    `<g filter="url(#macos-shadow)" transform="translate(${offset} ${offset}) scale(${scale})">`,
    inner,
    "</g>",
    "</svg>",
  ].join("\n");
}

/** Render an SVG to a PNG of `px` x `px`. */
export function renderPng(svg, px) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: px },
    font: { loadSystemFonts: false },
  });
  return Buffer.from(resvg.render().asPng());
}

/** A full-bleed PNG of the master at `px`, with the small-size tuning. */
export function renderFullBleed(master, px) {
  return renderPng(boldenFace(master, faceOutlineUnits(px)), px);
}

/** A macOS-grid PNG at `px`, with the small-size tuning for its body. */
export function renderMacos(master, px) {
  const bodyPx = px * MACOS_BODY_RATIO;
  return renderPng(macosSvg(boldenFace(master, faceOutlineUnits(bodyPx))), px);
}

// ------------------------------------------------- layered macOS 26 icon

/** The Icon Composer document, relative to ICONS_DIR. */
export const ICON_COMPOSER_DIR = "icon.icon";

/** Find one element of the master by a pattern; fails loudly when it is gone. */
function extractElement(svg, re, what) {
  const m = svg.match(re);
  if (!m) throw new Error(`master SVG has no ${what}`);
  return m[0];
}

/**
 * The master's layers as Icon Composer images: SVGs on the 1024 pt canvas,
 * whose viewBox is the frame's outer rectangle, so the frame fills the canvas
 * and macOS clips it to its own icon shape. The frame loses its rounded
 * corners for the same reason; #background and #face are unchanged.
 */
export function iconComposerLayers(master) {
  const defs = extractElement(master, /<defs>[\s\S]*?<\/defs>/, "<defs>");
  const frame = extractElement(master, /<g id="frame">[\s\S]*?<\/g>/, '<g id="frame">');
  const background = extractElement(
    master,
    /<rect id="background"[^>]*\/>/,
    '<rect id="background">'
  );
  const face = extractElement(master, /<g id="face"[\s\S]*?<\/g>/, '<g id="face">');
  const outer = extractElement(frame, /<rect\b[^>]*>/, "frame rectangle");
  const attr = (name) => {
    const m = outer.match(new RegExp(`\\b${name}="([^"]+)"`));
    if (!m) throw new Error(`the frame rectangle has no ${name}`);
    return m[1];
  };
  const viewBox = ["x", "y", "width", "height"].map(attr).join(" ");
  const layer = (body) =>
    [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="1024" height="1024">`,
      body,
      "</svg>",
      "",
    ].join("\n");
  return {
    "frame.svg": layer(`${defs}\n${frame.replace(/ r[xy]="[^"]*"/g, "")}`),
    "background.svg": layer(background),
    "face.svg": layer(face),
  };
}

/** "#1a1a2e" -> "srgb:0.10196,0.10196,0.18039,1.00000" (Icon Composer colour). */
export function iconComposerColor(hex) {
  const m = hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const channels = m.slice(1).map((c) => (parseInt(c, 16) / 255).toFixed(5));
  return `srgb:${channels.join(",")},1.00000`;
}

/**
 * icon.json. Groups are listed top first. The face is the glass foreground;
 * the background group (#background over #frame) sits on a fill in the
 * background colour, which macOS replaces with the tint colour in the tinted
 * appearance and with glass in the clear one.
 */
export function iconComposerJson(master) {
  const background = extractElement(
    master,
    /<rect id="background"[^>]*\/>/,
    '<rect id="background">'
  );
  const fill = background.match(/\bfill="(#[0-9a-fA-F]{6})"/);
  if (!fill) throw new Error('<rect id="background"> has no #rrggbb fill');
  const doc = {
    fill: { solid: iconComposerColor(fill[1]) },
    groups: [
      {
        name: "face",
        layers: [{ "image-name": "face.svg", name: "face", glass: true }],
        shadow: { kind: "neutral", opacity: 0.5 },
        translucency: { enabled: false, value: 0 },
      },
      {
        name: "background",
        layers: [
          { "image-name": "background.svg", name: "background", glass: false },
          { "image-name": "frame.svg", name: "frame", glass: false },
        ],
        shadow: { kind: "none", opacity: 0 },
        translucency: { enabled: false, value: 0 },
      },
    ],
    "supported-platforms": { squares: "shared" },
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** The files of icon.icon/: path relative to ICONS_DIR -> bytes. */
export function generateIconComposer(master) {
  const files = { [`${ICON_COMPOSER_DIR}/icon.json`]: Buffer.from(iconComposerJson(master)) };
  for (const [name, svg] of Object.entries(iconComposerLayers(master))) {
    files[`${ICON_COMPOSER_DIR}/Assets/${name}`] = Buffer.from(svg);
  }
  return files;
}

/** Files under icon.icon/ that the generator does not make (relative paths). */
export function findStrayFiles(generated, iconsDir = ICONS_DIR) {
  const root = join(iconsDir, ICON_COMPOSER_DIR);
  if (!existsSync(root)) return [];
  const stray = [];
  const walk = (rel) => {
    for (const entry of readdirSync(join(iconsDir, rel), { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (!(path in generated)) stray.push(path);
    }
  };
  walk(ICON_COMPOSER_DIR);
  return stray.sort();
}

// ---------------------------------------------------------------- PNG decode

/** Decode an 8-bit RGBA, non-interlaced PNG (what resvg writes). */
export function decodePng(buf) {
  const sig = "89504e470d0a1a0a";
  if (buf.subarray(0, 8).toString("hex") !== sig) throw new Error("not a PNG");
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let bitDepth = 0;
  let interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error(
      `unsupported PNG (depth ${bitDepth}, colour ${colorType}, interlace ${interlace})`
    );
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? out[dst + x - 4] : 0;
      const b = y > 0 ? out[dst - stride + x] : 0;
      const c = x >= 4 && y > 0 ? out[dst - stride + x - 4] : 0;
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`bad PNG filter ${filter}`);
      out[dst + x] = v & 0xff;
    }
  }
  return { width, height, rgba: out };
}

// ---------------------------------------------------------------- ICNS / ICO

/** icns RLE for one channel: literal runs (n-1) and repeats (n+125). */
function icnsRle(bytes) {
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    let run = 1;
    while (i + run < bytes.length && run < 130 && bytes[i + run] === bytes[i]) run++;
    if (run >= 3) {
      out.push(run + 125, bytes[i]);
      i += run;
      continue;
    }
    const start = i;
    while (i < bytes.length && i - start < 128) {
      if (i + 2 < bytes.length && bytes[i] === bytes[i + 1] && bytes[i] === bytes[i + 2]) break;
      i++;
    }
    out.push(i - start - 1, ...bytes.subarray(start, i));
  }
  return Buffer.from(out);
}

function icnsUnrle(buf, pos, count) {
  const out = Buffer.alloc(count);
  let n = 0;
  while (n < count) {
    const h = buf[pos++];
    if (h < 0x80) {
      buf.copy(out, n, pos, pos + h + 1);
      pos += h + 1;
      n += h + 1;
    } else {
      out.fill(buf[pos++], n, n + h - 125);
      n += h - 125;
    }
  }
  return { bytes: out, pos };
}

/** The ARGB payload of ic04/ic05 from a PNG. */
export function encodeArgb(png) {
  const { width, height, rgba } = decodePng(png);
  const n = width * height;
  const parts = [Buffer.from("ARGB")];
  for (const ch of [3, 0, 1, 2]) {
    const plane = Buffer.alloc(n);
    for (let i = 0; i < n; i++) plane[i] = rgba[i * 4 + ch];
    parts.push(icnsRle(plane));
  }
  return Buffer.concat(parts);
}

export function decodeArgb(buf, size) {
  if (buf.toString("latin1", 0, 4) !== "ARGB") throw new Error("not an ARGB icns image");
  const n = size * size;
  const rgba = Buffer.alloc(n * 4);
  let pos = 4;
  for (const ch of [3, 0, 1, 2]) {
    const r = icnsUnrle(buf, pos, n);
    pos = r.pos;
    for (let i = 0; i < n; i++) rgba[i * 4 + ch] = r.bytes[i];
  }
  return { width: size, height: size, rgba };
}

export function buildIcns(entries) {
  const chunks = entries.map(([type, data]) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, "latin1");
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  });
  const head = Buffer.alloc(8);
  head.write("icns", 0, "latin1");
  head.writeUInt32BE(8 + chunks.reduce((s, c) => s + c.length, 0), 4);
  return Buffer.concat([head, ...chunks]);
}

export function parseIcns(buf) {
  if (buf.toString("latin1", 0, 4) !== "icns") throw new Error("not an icns file");
  const entries = [];
  let pos = 8;
  while (pos < buf.length) {
    const type = buf.toString("latin1", pos, pos + 4);
    const len = buf.readUInt32BE(pos + 4);
    entries.push([type, buf.subarray(pos + 8, pos + len)]);
    pos += len;
  }
  return entries;
}

export function buildIco(images) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(([size, png], i) => {
    const e = i * 16;
    dir[e] = size >= 256 ? 0 : size;
    dir[e + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, e + 4); // colour planes
    dir.writeUInt16LE(32, e + 6); // bits per pixel
    dir.writeUInt32LE(png.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([head, dir, ...images.map(([, png]) => png)]);
}

export function parseIco(buf) {
  const count = buf.readUInt16LE(4);
  const images = [];
  for (let i = 0; i < count; i++) {
    const e = 6 + i * 16;
    const size = buf[e] || 256;
    const len = buf.readUInt32LE(e + 8);
    const off = buf.readUInt32LE(e + 12);
    images.push([size, buf.subarray(off, off + len)]);
  }
  return images;
}

// ---------------------------------------------------------------- generation

/** Every icon file: name -> bytes. */
export function generateIcons(master = readFileSync(MASTER_SVG, "utf8")) {
  const files = {};
  for (const [name, px] of Object.entries(PNG_OUTPUTS)) {
    files[name] = renderFullBleed(master, px);
  }
  files["icon.ico"] = buildIco(ICO_SIZES.map((px) => [px, renderFullBleed(master, px)]));
  files["icon.icns"] = buildIcns(
    ICNS_ENTRIES.map(([type, px, enc]) => {
      const png = renderMacos(master, px);
      return [type, enc === "argb" ? encodeArgb(png) : png];
    })
  );
  Object.assign(files, generateIconComposer(master));
  return files;
}

/** Text files (the Icon Composer document) are compared byte for byte. */
function isTextFile(name) {
  return name.endsWith(".json") || name.endsWith(".svg");
}

/** The images inside one icon file, decoded: [label, {width, height, rgba}]. */
export function decodeIconFile(name, buf) {
  if (name.endsWith(".png")) return [[name, decodePng(buf)]];
  if (name.endsWith(".ico")) {
    return parseIco(buf).map(([size, png]) => [`${name} ${size}px`, decodePng(png)]);
  }
  if (name.endsWith(".icns")) {
    const sizes = Object.fromEntries(ICNS_ENTRIES.map(([t, px]) => [t, px]));
    return parseIcns(buf).map(([type, data]) => [
      `${name} ${type}`,
      data.toString("latin1", 0, 4) === "ARGB" ? decodeArgb(data, sizes[type]) : decodePng(data),
    ]);
  }
  throw new Error(`unknown icon type: ${name}`);
}

/** Tolerances for pixel comparison: max channel delta and mean delta. */
export const MAX_CHANNEL_DELTA = 16;
export const MAX_MEAN_DELTA = 0.5;

/** Compare two decoded images; returns null when equal within tolerance. */
export function compareImages(a, b) {
  if (a.width !== b.width || a.height !== b.height) {
    return `size ${a.width}x${a.height} != ${b.width}x${b.height}`;
  }
  let max = 0;
  let sum = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    // Compare premultiplied colour: RGB under alpha 0 is invisible.
    const aa = a.rgba[i + 3];
    const ba = b.rgba[i + 3];
    for (let c = 0; c < 3; c++) {
      const d = Math.abs((a.rgba[i + c] * aa) / 255 - (b.rgba[i + c] * ba) / 255);
      sum += d;
      if (d > max) max = d;
    }
    const d = Math.abs(aa - ba);
    sum += d;
    if (d > max) max = d;
  }
  const mean = sum / a.rgba.length;
  if (max > MAX_CHANNEL_DELTA || mean > MAX_MEAN_DELTA) {
    return `pixels differ (max ${max.toFixed(1)}, mean ${mean.toFixed(3)})`;
  }
  return null;
}

/** Compare generated icons with the committed ones; returns drift messages. */
export function findDrift(generated, readCommitted) {
  const problems = [];
  for (const [name, buf] of Object.entries(generated)) {
    let committed;
    try {
      committed = readCommitted(name);
    } catch {
      problems.push(`${name}: missing`);
      continue;
    }
    if (committed.equals(buf)) continue;
    if (isTextFile(name)) {
      problems.push(`${name}: content differs`);
      continue;
    }
    let want;
    let have;
    try {
      want = decodeIconFile(name, buf);
      have = decodeIconFile(name, committed);
    } catch (err) {
      problems.push(`${name}: ${err.message}`);
      continue;
    }
    if (want.length !== have.length || want.some(([l], i) => l !== have[i][0])) {
      problems.push(`${name}: image list differs`);
      continue;
    }
    want.forEach(([label, img], i) => {
      const diff = compareImages(img, have[i][1]);
      if (diff) problems.push(`${label}: ${diff}`);
    });
  }
  return problems;
}

function main(argv) {
  const generated = generateIcons();
  if (argv.includes("--check")) {
    const problems = findDrift(generated, (name) => readFileSync(join(ICONS_DIR, name)));
    for (const name of findStrayFiles(generated)) problems.push(`${name}: not generated`);
    if (problems.length) {
      console.error("App icons are out of date with app/public/termihub.svg:");
      for (const p of problems) console.error(`  ${p}`);
      console.error("Regenerate them: node scripts/internal/generate-app-icons.mjs");
      return 1;
    }
    console.log(
      `App icons match app/public/termihub.svg (${Object.keys(generated).length} files).`
    );
    return 0;
  }
  for (const [name, buf] of Object.entries(generated)) {
    mkdirSync(dirname(join(ICONS_DIR, name)), { recursive: true });
    writeFileSync(join(ICONS_DIR, name), buf);
  }
  console.log(`Wrote ${Object.keys(generated).length} icon files to app/src-tauri/icons/.`);
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
