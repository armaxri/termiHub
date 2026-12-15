/**
 * #6798: a disabled primary Button has one look, whether it is natively
 * `disabled` (the unlock dialog's Unlock, #6719) or `aria-disabled` (the
 * connection editor's keyboard-reachable Save, #5286/#6695).
 *
 * Both kinds are placed side by side in the booted app with the real `ui.css`
 * and the Button primitive's class list. For every built-in theme, high
 * contrast included, the browser's resolved fill, border and label colour must
 * be identical, the label must reach 3:1 on the fill, and the fill must not be
 * a secondary button's surface. The pair is screenshotted for the record.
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

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/**
 * Resolve any opaque CSS colour to `#rrggbb` by painting one canvas pixel:
 * `color-mix()` computes to `color(srgb …)`, which `fillStyle` echoes back.
 */
async function toHex(page: Page, color: string): Promise<string> {
  return page.evaluate((c) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
  }, color);
}

test("native and aria-disabled primaries look the same in every built-in theme", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();

  // The Button primitive's classes for a md primary / secondary (Button.tsx).
  await page.evaluate(() => {
    const row = document.createElement("div");
    row.setAttribute("data-testid", "disabled-primary-sample");
    row.style.cssText =
      "position:fixed;top:40px;left:40px;z-index:99999;display:flex;gap:12px;" +
      "padding:16px;background:var(--bg-primary)";
    const make = (label: string, cls: string, attrs: Record<string, string>) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `ui-btn ${cls}`;
      b.textContent = label;
      for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
      row.appendChild(b);
    };
    make("Unlock", "ui-btn--primary", { disabled: "", "data-testid": "native" });
    make("Save", "ui-btn--primary", { "aria-disabled": "true", "data-testid": "aria" });
    make("Cancel", "ui-btn--secondary", { "data-testid": "secondary" });
    document.body.appendChild(row);
  });
  const sample = page.locator("[data-testid=disabled-primary-sample]");

  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const look = await sample.evaluate((row) => {
      const read = (id: string) => {
        const s = getComputedStyle(row.querySelector(`[data-testid=${id}]`)!);
        return { bg: s.backgroundColor, border: s.borderTopColor, color: s.color };
      };
      return { native: read("native"), aria: read("aria"), secondary: read("secondary") };
    });

    expect(look.aria, `${theme}: aria-disabled primary vs native disabled`).toEqual(look.native);
    const fill = await toHex(page, look.native.bg);
    const label = await toHex(page, look.native.color);
    expect(
      contrastRatio(label, fill),
      `${theme}: label ${label} on ${fill}`
    ).toBeGreaterThanOrEqual(3);
    expect(fill, `${theme}: disabled primary shares the secondary fill`).not.toBe(
      await toHex(page, look.secondary.bg)
    );

    const file = join(SCREENS, "disabled-primary", `disabled-primary-${theme}.png`);
    await sample.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`disabled primaries (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
});
