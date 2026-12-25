/**
 * The file editor takes the Appearance font (#8719), in the rendered app: with
 * font size 18, line height 1.5 and a family set, a scratch editor's text lines
 * render at 18 px in that family, half as tall again as Monaco's own spacing.
 * The capture lands in screens/editor-font/ for human review.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "editor-font");
const SAMPLE = ["server {", "    listen 443 ssl;", "    server_name example.com;", "}"].join("\n");

test.use({ viewport: { width: 1280, height: 800 } });

test("the file editor renders at the Appearance font size, family and line height", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = {
      settingsOverrides: { fontSize: 18, lineHeight: 1.5, fontFamily: "Courier New" },
    };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((content) => {
    const store = window.__visual.store.getState() as unknown as {
      openScratchEditorTab(title: string, fileName: string, content: string): void;
    };
    store.openScratchEditorTab("nginx.conf", "nginx.conf", content);
  }, SAMPLE);
  const line = page.locator(".monaco-editor .view-lines .view-line").first();
  await expect(line).toContainText("server");

  // Monaco re-measures once the chosen face has loaded and then re-renders
  // its lines, replacing the nodes; a node read across that swap is detached
  // and has no computed style. Query the first line afresh on each poll until
  // it renders at the set size.
  const readStyle = () =>
    page.evaluate(() => {
      const el = document.querySelector(".monaco-editor .view-lines .view-line");
      const s = el ? getComputedStyle(el) : null;
      const mac = navigator.userAgent.includes("Macintosh");
      return {
        size: s?.fontSize ?? "",
        family: s?.fontFamily ?? "",
        height: s ? parseFloat(s.height) : NaN,
        mac,
      };
    });
  await expect.poll(async () => (await readStyle()).size).toBe("18px");
  const style = await readStyle();
  expect(style.size).toBe("18px");
  expect(style.family).toMatch(/^"?Courier New"?,/);
  // Monaco's own spacing is 1.35x the size off macOS and 1.5x on it; the
  // setting makes it half as tall again.
  expect(style.height).toBe(Math.round(18 * (style.mac ? 1.5 : 1.35) * 1.5));

  const file = join(DIR, "editor-font-18.png");
  await page.locator(".file-editor").first().screenshot({ path: file, animations: "disabled" });
  await testInfo.attach("editor at font size 18", { path: file, contentType: "image/png" });
});
