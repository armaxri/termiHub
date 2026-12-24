/**
 * #6938: the remote-desktop hover toolbar fits a tab at the minimum window
 * (800x600, sidebar open) with every combination of its controls — keyboard
 * released or captured, the ⌘ note and Send Windows key (#6930), Files, the
 * monitor selector, view-only and a long host name. Renders the real toolbar
 * (harness/remote-desktop-toolbar-fit.html) with the Windows/Linux and the
 * macOS chord labels, in dark and light, checks that nothing overflows or is
 * cut, that the keyboard hint stays whole, and that the actions moved into
 * "More actions" are there. Screenshots land in
 * `test-results/screens/remote-desktop-toolbar-fit/`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

const DIR = join(SCREENS, "remote-desktop-toolbar-fit");
const STYLED_CLASSES = styledPrimitiveClasses();
const id = (testId: string) => `[data-testid="${testId}"]`;
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const PLATFORMS = [
  { name: "linux", userAgent: undefined },
  { name: "mac", userAgent: MAC_UA },
] as const;

/** What sticks out of a toolbar: its content, or a child past its box. */
async function misfit(strip: Locator): Promise<string[]> {
  return strip.evaluate((surface) => {
    const bar = surface.querySelector<HTMLElement>('[data-testid="remote-desktop-toolbar"]');
    if (!bar) return ["no toolbar"];
    const problems: string[] = [];
    const s = surface.getBoundingClientRect();
    const b = bar.getBoundingClientRect();
    if (b.left < s.left - 0.5 || b.right > s.right + 0.5) {
      problems.push(`toolbar ${b.left}..${b.right} leaves the tab ${s.left}..${s.right}`);
    }
    if (bar.scrollWidth > bar.clientWidth) {
      problems.push(`content ${bar.scrollWidth}px wider than the toolbar ${bar.clientWidth}px`);
    }
    const glyphs = new Map<string, string[]>();
    for (const child of Array.from(bar.children) as HTMLElement[]) {
      const r = child.getBoundingClientRect();
      const name = child.dataset.testid ?? child.className;
      if (r.right > b.right + 0.5 || r.left < b.left - 0.5) problems.push(`${name} is cut off`);
      if (r.height > b.height) problems.push(`${name} wraps (${r.height}px tall)`);
      // Each control's leading glyph (the scale menu's chevron is not one).
      const glyph = Array.from(child.querySelectorAll("svg[class*='lucide-']"))
        .map((svg) => (svg.getAttribute("class") ?? "").match(/lucide-[a-z0-9-]+/)?.[0])
        .find((cls) => cls && cls !== "lucide-chevron-down");
      if (glyph) glyphs.set(glyph, [...(glyphs.get(glyph) ?? []), name]);
    }
    // One glyph, one meaning (#8477): no two controls draw the same glyph.
    for (const [glyph, names] of glyphs) {
      if (names.length > 1) problems.push(`${names.join(" and ")} share ${glyph}`);
    }
    // Disconnect is the last control in every state (#8477).
    const last = bar.lastElementChild as HTMLElement | null;
    if (last?.dataset.testid !== "remote-desktop-disconnect") {
      problems.push(
        `the last control is ${last?.dataset.testid ?? last?.className}, not Disconnect`
      );
    }
    return problems;
  });
}

async function open(page: Page, theme: string): Promise<void> {
  await page.goto(`/tests/visual/harness/remote-desktop-toolbar-fit.html?theme=${theme}`);
  await page.locator(id("rd-fit-gallery")).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

for (const platform of PLATFORMS) {
  test.describe(`toolbar at 800x600 on ${platform.name}`, () => {
    // The strips are as wide as a tab at 800x600; the window is taller only so
    // that every strip is on screen at once for the audit and the shot.
    test.use({ viewport: { width: 800, height: 1800 }, userAgent: platform.userAgent });

    for (const theme of ["dark", "light"] as const) {
      test(`every control fits in ${theme}`, async ({ page }) => {
        await open(page, theme);
        const strips = page.locator('[data-testid^="rd-fit-"]:not([data-testid="rd-fit-gallery"])');
        const count = await strips.count();
        expect(count).toBeGreaterThan(20);
        for (let i = 0; i < count; i++) {
          const strip = strips.nth(i);
          const name = (await strip.getAttribute("data-testid")) ?? `strip ${i}`;
          expect.soft(await misfit(strip), name).toEqual([]);
          // Clipboard and Disconnect never leave the bar; the hint says where keys go.
          await expect.soft(strip.locator(id("remote-desktop-clipboard-btn"))).toBeVisible();
          await expect.soft(strip.locator(id("remote-desktop-disconnect"))).toBeVisible();
          if (!name.includes("viewonly")) {
            await expect
              .soft(strip.locator(id("remote-desktop-release-hint")))
              .toContainText(name.includes("captured") ? "remote" : "termiHub");
          }
        }
        const issues = await page.evaluate(auditLayout, {
          root: id("rd-fit-gallery"),
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues).toEqual([]);
        await page
          .locator(id("rd-fit-gallery"))
          .screenshot({ path: join(DIR, `gallery--${platform.name}--${theme}.png`) });
      });

      test(`"More actions" holds what left the bar in ${theme}`, async ({ page }) => {
        await open(page, theme);
        const widest = page.locator(id("rd-fit-captured_cmd-ctrl_files-warning_monitors_longhost"));
        await widest.locator(id("remote-desktop-more")).click();
        const menu = page.locator(id("remote-desktop-more-menu"));
        await expect(menu).toBeVisible();
        for (const action of [
          "remote-desktop-cad",
          "remote-desktop-windows-key",
          "remote-desktop-scale",
          "remote-desktop-monitor",
          "remote-desktop-fullscreen",
        ]) {
          await expect.soft(menu.locator(id(action))).toBeVisible();
        }
        // Scaling is a sub-menu of the modes with the current one ticked (#8477).
        await expect(menu.locator(id("remote-desktop-scale"))).toHaveAttribute(
          "data-scale-mode",
          "fit"
        );
        await page.screenshot({ path: join(DIR, `more-menu--${platform.name}--${theme}.png`) });
        await menu.locator(id("remote-desktop-scale")).click();
        const modes = page.locator(id("remote-desktop-scale-menu"));
        await expect(modes).toBeVisible();
        await expect(modes.locator(id("remote-desktop-scale-fit"))).toHaveAttribute(
          "aria-checked",
          "true"
        );
        await expect(modes.locator('[role="menuitemradio"]')).toHaveCount(3);
        await page.screenshot({ path: join(DIR, `scale-menu--${platform.name}--${theme}.png`) });
      });
    }
  });
}
