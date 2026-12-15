/**
 * #6584: cut names, tab titles and two-line names measure their text with a
 * canvas cached per font, not a hidden probe laid out in the label (a forced
 * reflow per call). That is only right where the canvas measures text exactly
 * as the page lays it out. This checks it in the real app stylesheet: for the
 * bundled UI font (Geist) at the sizes, weights and letter-spacings the app's
 * labels use, the canvas width of each name, rounded up to a layout unit
 * (1/64 px), is the width of the same name laid out in a probe, and the
 * measurer really takes the canvas (no probe for a Latin name). Text the
 * canvas may draw in another fallback font (Japanese) keeps the probe.
 *
 * jsdom has neither a canvas nor fonts, so this runs in Chromium. Run
 * `pnpm exec playwright test -c tests/visual/playwright.config.ts textMeasure`.
 */

import { expect, test } from "@playwright/test";

const NAMES = [
  "…",
  "Pr…",
  "Production database replica in the Frankfurt datacenter",
  "Kubernetes exec for the Frankfurt production cluster",
  "quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf",
  "api.staging.example.com/v2/health/readiness",
  "WAVE AVATAR iiii llll 0123456789",
  "Ünïcödé naïve café – “quoted” ‘names’",
  "Edge gateway in the Frankfurt datacenter rack",
];

test("canvas text widths match the page's for the UI font (#6584)", async ({ page }) => {
  await page.goto("/tests/visual/harness/index.html");
  await page.locator("[data-testid=sidebar]").waitFor();

  const result = await page.evaluate(async (names) => {
    await document.fonts.ready;
    const measure =
      (await import("/app/src/utils/textMeasure.ts")) as typeof import("../../app/src/utils/textMeasure");
    const styles = [
      "font-size: var(--font-size-md)",
      "font-size: var(--font-size-sm); font-weight: 500",
      "font-size: var(--font-size-xs); font-weight: 600; letter-spacing: var(--letter-spacing-label)",
      "font-size: var(--font-size-lg); letter-spacing: var(--letter-spacing-ui)",
      "font-size: var(--font-size-md); letter-spacing: 0.04em",
    ];
    const mismatches: string[] = [];
    let probes = 0;
    const observer = new MutationObserver((records) => {
      for (const r of records) probes += r.addedNodes.length;
    });
    for (const css of styles) {
      const label = document.createElement("span");
      label.style.cssText = `position: fixed; top: 0; left: 0; white-space: nowrap; ${css}`;
      document.body.appendChild(label);
      const width = measure.textMeasurer(label);
      observer.observe(label, { childList: true });
      for (const name of names) {
        const canvas = width(name);
        const laidOut = measure.domTextWidthIn(label, name);
        if (Math.abs(canvas - laidOut) > 1 / 128)
          mismatches.push(`${css} ${JSON.stringify(name)}: canvas ${canvas}, page ${laidOut}`);
      }
      // The page's own probes above are counted too: two per name would mean
      // the measurer took the probe as well.
      await Promise.resolve();
      observer.disconnect();
      const probesHere = probes;
      probes = 0;
      if (probesHere !== names.length) mismatches.push(`${css}: ${probesHere} probes`);
      label.remove();
    }
    // Japanese is drawn from a fallback font: it keeps the probe.
    const label = document.createElement("span");
    document.body.appendChild(label);
    observer.observe(label, { childList: true });
    measure.textMeasurer(label)("日本語テスト");
    await Promise.resolve();
    observer.disconnect();
    label.remove();
    return { mismatches, fallbackProbes: probes };
  }, NAMES);

  expect(result.mismatches).toEqual([]);
  expect(result.fallbackProbes).toBe(1);
});
