/**
 * Paint and grade the #6380 glyph sample (see terminalGlyphs.spec.ts).
 *
 * Shared by the WebGL spec and the DOM spec: the DOM one must turn WebGL off
 * with a file-level launch option, so the two renderers live in two files.
 */

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { writeFileSync } from "node:fs";

import {
  gradeGlyphs,
  measureRow,
  UnpaintedRowError,
  type CellInk,
  type GlyphVerdict,
  type RowPixels,
} from "./glyphGeometry";

/** The graded line: hyphens between digits and letters, colons, periods. */
export const GLYPH_SAMPLE = '2026-12-04 09:33:26 INFO: a-b-c 127.0.0.1:50927 - "GET /x-y HTTP/1.1"';

export interface RowShot {
  tabId: string;
  renderer: string | undefined;
  fontFamily: string;
  dpr: number;
  cellWidth: number;
  clip: { x: number; y: number; width: number; height: number };
  background: [number, number, number];
}

/** Open a default local terminal, paint the sample on row 0, return where it is. */
export async function paintSample(page: Page): Promise<RowShot> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { terminal: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  const tabId = await page.evaluate(
    () =>
      window.__visual.store
        .getState()
        .addTab(
          "Glyphs",
          "local",
          { type: "local", config: {} },
          { contentType: "terminal" }
        ) as string
  );
  return page.evaluate(
    async ({ id, sample }) => {
      interface XtermLike {
        cols: number;
        options: { fontFamily?: string; theme?: { background?: string } };
        write(data: string, done: () => void): void;
        _core: {
          _renderService: {
            dimensions: {
              css: { cell: { width: number; height: number } };
              device: { cell: { width: number } };
            };
          };
        };
      }
      const el = document.querySelector<HTMLElement>(`[data-testid="terminal-renderer-${id}"]`);
      const xterm = (el as (HTMLElement & { _xtermInstance?: XtermLike }) | null)?._xtermInstance;
      if (!el || !xterm) throw new Error("terminal not mounted");
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      // Let the web font load and the re-measure it causes settle (#5287).
      await document.fonts.ready;
      for (let i = 0; i < 20; i++) await frame();
      await new Promise<void>((r) => xterm.write(`\x1b[H\x1b[2J${sample}\r\n`, r));
      for (let i = 0; i < 10; i++) await frame();
      const screen = el.querySelector<HTMLElement>(".xterm-screen");
      if (!screen) throw new Error("no .xterm-screen");
      const rect = screen.getBoundingClientRect();
      const dims = xterm._core._renderService.dimensions;
      // The theme background is what an unpainted cell shows.
      const hex = (xterm.options.theme?.background ?? "#000000").replace("#", "");
      const rgb: [number, number, number] = [0, 2, 4].map((i) =>
        parseInt(hex.slice(i, i + 2), 16)
      ) as [number, number, number];
      return {
        tabId: id,
        renderer: el.dataset.terminalRenderer,
        fontFamily: xterm.options.fontFamily ?? "",
        dpr: window.devicePixelRatio,
        cellWidth: dims.css.cell.width * window.devicePixelRatio,
        clip: {
          x: rect.left,
          y: rect.top,
          width: sample.length * dims.css.cell.width,
          height: dims.css.cell.height,
        },
        background: rgb,
      };
    },
    { id: tabId, sample: GLYPH_SAMPLE }
  );
}

/** Decode a PNG's device pixels (RGBA) with the browser's own decoder. */
export async function decodePng(page: Page, png: Buffer): Promise<RowPixels> {
  const decoded = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: img.width, height: img.height, data: Array.from(img.data) };
  }, png.toString("base64"));
  return { ...decoded, data: Uint8ClampedArray.from(decoded.data) };
}

/**
 * Read row 0 back from the WebGL canvas itself (#4970's technique): repaint and
 * copy in the animation frame the renderer draws in, while its drawing buffer
 * still holds the pixels. A page screenshot of the WebGL canvas at a
 * fractional device pixel ratio comes back blank in headless Chromium.
 */
async function readWebglRow(page: Page, shot: RowShot): Promise<RowPixels> {
  const row = await page.evaluate(
    ({ id, width, height }) =>
      new Promise<{ width: number; height: number; data: number[] }>((resolve, reject) => {
        interface XtermLike {
          rows: number;
          refresh(start: number, end: number): void;
        }
        const el = document.querySelector<HTMLElement>(`[data-testid="terminal-renderer-${id}"]`);
        const xterm = (el as (HTMLElement & { _xtermInstance?: XtermLike }) | null)?._xtermInstance;
        const canvas = Array.from(
          el?.querySelectorAll<HTMLCanvasElement>(".xterm-screen > canvas") ?? []
        ).find((c) => c.classList.length === 0);
        if (!xterm || !canvas) {
          reject(new Error("no WebGL canvas"));
          return;
        }
        xterm.refresh(0, xterm.rows - 1);
        requestAnimationFrame(() => {
          const copy = document.createElement("canvas");
          copy.width = width;
          copy.height = height;
          const ctx = copy.getContext("2d");
          if (!ctx) {
            reject(new Error("no 2d context"));
            return;
          }
          ctx.drawImage(canvas, 0, 0);
          resolve({ width, height, data: Array.from(ctx.getImageData(0, 0, width, height).data) });
        });
      }),
    {
      id: shot.tabId,
      width: Math.round(GLYPH_SAMPLE.length * shot.cellWidth),
      height: Math.round(shot.clip.height * shot.dpr),
    }
  );
  return { ...row, data: Uint8ClampedArray.from(row.data) };
}

/** Encode device pixels as a PNG (through the page) for the run's artifacts. */
async function encodePng(page: Page, row: RowPixels): Promise<Buffer> {
  const b64 = await page.evaluate(
    async ({ width, height, data }) => {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      ctx.putImageData(new ImageData(Uint8ClampedArray.from(data), width, height), 0, 0);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = "";
      for (const b of bytes) bin += String.fromCharCode(b);
      return btoa(bin);
    },
    { width: row.width, height: row.height, data: Array.from(row.data) }
  );
  return Buffer.from(b64, "base64");
}

/** The sample row's device pixels: the WebGL canvas read back, or a DOM screenshot. */
async function captureRow(page: Page, shot: RowShot): Promise<RowPixels> {
  if (shot.renderer === "webgl") return readWebglRow(page, shot);
  const png = await page.screenshot({ clip: shot.clip, animations: "disabled" });
  return decodePng(page, png);
}

/** Paint the sample at `dpr`, grade it and fail with the numbers behind it. */
export async function gradeSample(
  page: Page,
  info: TestInfo,
  renderer: "webgl" | "dom",
  dpr: number
): Promise<void> {
  const shot = await paintSample(page);
  test.skip(
    renderer === "webgl" && shot.renderer !== "webgl",
    "this browser has no WebGL; the DOM spec still grades the glyphs"
  );
  expect(shot.renderer).toBe(renderer);
  expect(shot.dpr).toBe(dpr);
  // The renderer paints on a later frame (and again after a font load clears
  // its glyph atlas): grade the first painted row that reads the same twice.
  let graded: { row: RowPixels; cells: CellInk[]; verdict: GlyphVerdict } | undefined;
  let last = "";
  for (let attempt = 0; attempt < 40 && !graded; attempt++) {
    await page.waitForTimeout(100);
    const row = await captureRow(page, shot);
    try {
      const cells = measureRow(row, GLYPH_SAMPLE, shot.cellWidth, shot.background);
      const verdict = gradeGlyphs(cells);
      const key = JSON.stringify(cells);
      if (key === last) graded = { row, cells, verdict };
      last = key;
    } catch (err) {
      if (!(err instanceof UnpaintedRowError)) throw err;
      last = "";
    }
  }
  if (!graded) throw new Error("the sample row never painted a stable frame");
  const { cells, verdict } = graded;
  // Saved next to the run's other screenshots (uploaded by CI for review).
  writeFileSync(
    info.outputPath(`glyph-row-${renderer}-${dpr}x.png`),
    await encodePng(page, graded.row)
  );
  await info.attach("glyph-verdict.json", {
    body: JSON.stringify({ ...shot, ...verdict, cells }, null, 2),
    contentType: "application/json",
  });
  expect(
    verdict.failures,
    `${shot.fontFamily.split(",")[0]} at ${dpr}x on ${renderer}: ${JSON.stringify({
      hyphen: verdict.hyphenWidthRatio,
      colonToPeriod: verdict.colonToPeriod,
      cellWidth: shot.cellWidth,
    })}`
  ).toEqual([]);
}
