/**
 * #6886: the async Button's success flash is readable on every variant.
 *
 * The flash shows while the pointer still rests on the button, and the
 * primary variant's `:hover` fill used to win over the success rule: green
 * text on the blue accent, well under 3:1. Primary, secondary and danger
 * buttons in the success state are placed in the booted app with the real
 * `ui.css`; the primary is hovered. For every built-in theme, high contrast
 * included, the label must reach 4.5:1 on the resolved fill, and the fill
 * must not be the accent. The row is screenshotted for the record.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { contrastRatio } from "../../app/src/themes/contrast";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = [
  "dark",
  "light",
  "solarized-dark",
  "solarized-light",
  "high-contrast-dark",
  "high-contrast-light",
] as const;

const VARIANTS = ["primary", "secondary", "danger"] as const;

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Resolve any opaque CSS colour to `#rrggbb` by painting one canvas pixel. */
async function toHex(page: Page, color: string): Promise<string> {
  return page.evaluate((c) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
  }, color);
}

test("the success flash reaches 4.5:1 on every variant in every built-in theme", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();

  // The Button primitive's classes for a sm button in the success state.
  await page.evaluate((variants) => {
    const row = document.createElement("div");
    row.setAttribute("data-testid", "success-flash-sample");
    row.style.cssText =
      "position:fixed;top:40px;left:40px;z-index:99999;display:flex;gap:12px;" +
      "padding:16px;background:var(--bg-secondary)";
    for (const variant of variants) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `ui-btn ui-btn--${variant} ui-btn--sm ui-btn--success`;
      b.textContent = "Start";
      b.setAttribute("data-testid", `flash-${variant}`);
      row.appendChild(b);
    }
    document.body.appendChild(row);
  }, VARIANTS);
  const sample = page.locator("[data-testid=success-flash-sample]");

  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    // The pointer is still on the button when the flash shows.
    await page.locator("[data-testid=flash-primary]").hover();
    await settle(page);

    const accent = await toHex(
      page,
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--accent-color").trim()
      )
    );
    for (const variant of VARIANTS) {
      const look = await page.locator(`[data-testid=flash-${variant}]`).evaluate((b) => ({
        bg: getComputedStyle(b).backgroundColor,
        color: getComputedStyle(b).color,
      }));
      const fill = await toHex(page, look.bg);
      const label = await toHex(page, look.color);
      expect(
        contrastRatio(label, fill),
        `${theme} ${variant}: label ${label} on ${fill}`
      ).toBeGreaterThanOrEqual(4.5);
      expect(fill, `${theme} ${variant}: flash keeps the accent fill`).not.toBe(accent);
    }

    const file = join(SCREENS, "success-flash", `success-flash-${theme}.png`);
    await sample.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`success flash (${theme})`, { path: file, contentType: "image/png" });
  }
});
