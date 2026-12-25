/**
 * Editor find in High contrast dark and High contrast light (#8579), in the
 * rendered app: a scratch editor with two matches, find opened from the keyboard.
 *
 * Editor find takes the terminal find's look (`terminalSearchColors`): the
 * current match is a solid fill in the theme's warning hue, outlined, with its
 * text at 7:1; the find widget is outlined in the theme's border token. Each
 * check reads what the browser resolved and grades it against the theme
 * tokens. The captures land in screens/high-contrast/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { contrastRatio } from "../../app/src/themes/contrast";
import { highContrastDarkTheme } from "../../app/src/themes/high-contrast-dark";
import { highContrastLightTheme } from "../../app/src/themes/high-contrast-light";
import { terminalSearchColors } from "../../app/src/components/Terminal/terminalSearchColors";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = [highContrastDarkTheme, highContrastLightTheme] as const;
const DIR = join(SCREENS, "high-contrast");
const EDITOR = ".monaco-editor";
const SAMPLE = ["$ make deploy", "error: upstream timed out", "retrying", "error: again"].join(
  "\n"
);

test.use({ viewport: { width: 1280, height: 800 } });

/** Resolve any opaque CSS colour (`rgb(...)`) to `#rrggbb` through a canvas. */
async function toHex(page: Page, color: string): Promise<string> {
  return page.evaluate((c) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = c;
    return ctx.fillStyle;
  }, color);
}

async function openEditorFind(page: Page, theme: string): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.evaluate((content) => {
    const store = window.__visual.store.getState() as unknown as {
      openScratchEditorTab(title: string, fileName: string, content: string): void;
    };
    store.openScratchEditorTab("deploy.log", "deploy.log", content);
  }, SAMPLE);
  const editor = page.locator(EDITOR).first();
  await editor.waitFor();
  const textarea = editor.locator("textarea").first();
  await textarea.focus();
  // Monaco binds find to Ctrl+F unless it detects a Mac; headless Chromium
  // reports a non-Mac platform, so try Ctrl first and Cmd second.
  const widget = page.locator(".find-widget.visible");
  for (const key of ["Control+f", "Meta+f"]) {
    await textarea.press(key);
    if (
      await widget.waitFor({ timeout: 2000 }).then(
        () => true,
        () => false
      )
    )
      break;
  }
  const input = page.locator(".find-widget textarea, .find-widget input").first();
  await input.waitFor();
  await input.fill("error");
  await page.locator(".currentFindMatch").first().waitFor();
}

for (const theme of THEMES) {
  test(`editor find matches terminal find in ${theme.name}`, async ({ page }, testInfo) => {
    await openEditorFind(page, theme.id);
    const find = terminalSearchColors(theme);

    const editorClass = await page.locator(EDITOR).first().getAttribute("class");
    expect(editorClass, "Monaco runs its high contrast base").toMatch(/hc-(black|light)/);

    const current = await page
      .locator(".currentFindMatch")
      .first()
      .evaluate((el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, border: s.borderTopColor, width: s.borderTopWidth };
      });
    expect(await toHex(page, current.bg)).toBe(find.activeMatchBackground);
    expect(await toHex(page, current.border)).toBe(find.activeMatchBorder);
    expect(parseFloat(current.width)).toBeGreaterThanOrEqual(1);
    expect(
      contrastRatio(find.activeMatchForeground, find.activeMatchBackground)
    ).toBeGreaterThanOrEqual(7);

    const currentText = await page
      .locator(".currentFindMatchInline")
      .first()
      .evaluate((el) => getComputedStyle(el).color);
    expect(await toHex(page, currentText)).toBe(find.activeMatchForeground);

    const widget = await page
      .locator(".find-widget")
      .first()
      .evaluate((el) => {
        const s = getComputedStyle(el);
        return { color: s.borderTopColor, width: s.borderTopWidth, bg: s.backgroundColor };
      });
    expect(parseFloat(widget.width)).toBeGreaterThanOrEqual(1);
    expect(await toHex(page, widget.color)).toBe(theme.colors.borderPrimary);
    expect(
      contrastRatio(await toHex(page, widget.color), await toHex(page, widget.bg))
    ).toBeGreaterThanOrEqual(3);

    const file = join(DIR, `${theme.id}-editor-find.png`);
    await page.locator(".file-editor").first().screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`editor find (${theme.id})`, { path: file, contentType: "image/png" });
  });
}
