/**
 * #8323: a disabled switch that is off must not look like an enabled switch
 * that is off. With credential storage off, the "Save credentials" switch drew
 * exactly like the Favorite switch beside it: only the track tone moved, by a
 * shade nobody could see.
 *
 * Both are placed side by side in the booted app with the real `ui.css` and the
 * Toggle primitive's markup (a Radix Switch root and thumb). For every built-in
 * theme, high contrast included, the browser's resolved knob colour must differ
 * between the two, and the disabled switch's border must use `--text-disabled`,
 * the token a disabled checkbox and its label use. Under the OS forced-colours
 * mode the disabled border must differ too. The pair is screenshotted for the
 * record.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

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

test("a disabled-off switch looks different from an enabled-off one in every built-in theme", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();

  // The Toggle primitive's markup (Toggle.tsx over @radix-ui/react-switch).
  await page.evaluate(() => {
    const row = document.createElement("div");
    row.setAttribute("data-testid", "disabled-toggle-sample");
    row.style.cssText =
      "position:fixed;top:40px;left:40px;z-index:99999;display:flex;gap:16px;" +
      "padding:16px;background:var(--bg-primary)";
    const make = (id: string, state: "checked" | "unchecked", disabled: boolean) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ui-toggle";
      b.setAttribute("role", "switch");
      b.setAttribute("aria-checked", String(state === "checked"));
      b.setAttribute("data-state", state);
      b.setAttribute("data-testid", id);
      if (disabled) b.setAttribute("disabled", "");
      const thumb = document.createElement("span");
      thumb.className = "ui-toggle__thumb";
      thumb.setAttribute("data-state", state);
      b.appendChild(thumb);
      row.appendChild(b);
    };
    make("enabled-off", "unchecked", false);
    make("disabled-off", "unchecked", true);
    make("enabled-on", "checked", false);
    make("disabled-on", "checked", true);
    document.body.appendChild(row);
  });
  const sample = page.locator("[data-testid=disabled-toggle-sample]");

  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const look = await sample.evaluate((row) => {
      const read = (id: string) => {
        const root = row.querySelector<HTMLElement>(`[data-testid=${id}]`)!;
        const s = getComputedStyle(root);
        const thumb = getComputedStyle(root.querySelector(".ui-toggle__thumb")!);
        return { track: s.backgroundColor, border: s.borderTopColor, thumb: thumb.backgroundColor };
      };
      // The token as the browser resolves it, through a probe element.
      const probe = document.createElement("span");
      probe.style.color = "var(--text-disabled)";
      row.appendChild(probe);
      const textDisabled = getComputedStyle(probe).color;
      probe.remove();
      return {
        enabledOff: read("enabled-off"),
        disabledOff: read("disabled-off"),
        enabledOn: read("enabled-on"),
        disabledOn: read("disabled-on"),
        textDisabled,
      };
    });

    expect(look.disabledOff.thumb, `${theme}: disabled-off knob vs enabled-off knob`).not.toBe(
      look.enabledOff.thumb
    );
    expect(look.disabledOff.thumb, `${theme}: disabled-off knob tone`).toBe(look.textDisabled);
    expect(look.disabledOff.border, `${theme}: disabled-off border tone`).toBe(look.textDisabled);
    expect(look.disabledOn.track, `${theme}: disabled-on track vs enabled-on track`).not.toBe(
      look.enabledOn.track
    );

    const file = join(SCREENS, "disabled-toggle", `disabled-toggle-${theme}.png`);
    await sample.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`disabled toggles (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
});

test("a disabled switch keeps a disabled border under forced colours", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  const borders = await page.evaluate(() => {
    const make = (disabled: boolean) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ui-toggle";
      b.setAttribute("role", "switch");
      b.setAttribute("data-state", "unchecked");
      if (disabled) b.setAttribute("disabled", "");
      document.body.appendChild(b);
      return getComputedStyle(b).borderTopColor;
    };
    return { enabled: make(false), disabled: make(true) };
  });
  expect(borders.disabled, "forced colours: disabled vs enabled border").not.toBe(borders.enabled);
});
