/**
 * #6697: every connection type draws its own glyph in the sidebar, in all six
 * built-in themes. VNC and RDP were two monitors alike at 16px, Telnet drew
 * the Connections activity-bar glyph, and the jump-host route glyph was accent
 * blue, so it read as an action.
 *
 * The shots land in `test-results/screens/connection-type-icons/` with
 * `index.json`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "connection-type-icons");
const THEMES = [
  "dark",
  "light",
  "solarized-dark",
  "solarized-light",
  "high-contrast-dark",
  "high-contrast-light",
] as const;
const SITUATION =
  "Seven saved connections of seven types: can you tell each type by its glyph, and is the jump-host mark a status, not a button?";

/** One saved connection of each built-in type, plus one through a jump host. */
const TYPES: Record<string, Record<string, unknown>> = {
  local: {},
  ssh: { host: "build.example", username: "ana" },
  telnet: { host: "switch.example", port: 23 },
  serial: { port: "/dev/ttyUSB0" },
  docker: { image: "alpine" },
  vnc: { host: "kiosk.example", port: 5900 },
  rdp: { host: "win.example", port: 3389 },
};
const JUMP_ID = "icons-jump";

const SCENARIO: VisualScenario = {
  populated: true,
  extraConnections: [
    ...Object.entries(TYPES).map(([type, config]) => ({
      id: `icons-${type}`,
      name: `Type ${type}`,
      folderId: null,
      config: { type, config },
    })),
    {
      id: JUMP_ID,
      name: "Type ssh via bastion",
      folderId: null,
      config: {
        type: "ssh",
        config: { host: "app.example", username: "ana", jumpHosts: [{ host: "bastion" }] },
      },
    },
  ],
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

test.use({ viewport: { width: 1280, height: 800 } });

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      [
        {
          name: "sidebar--type-icons",
          situation: SITUATION,
          screenshots: THEMES.map((theme) => `sidebar--type-icons--${theme}.png`),
        },
      ],
      null,
      2
    )}\n`
  );
});

for (const theme of THEMES) {
  test(`#6697: each connection type has its own glyph (${theme})`, async ({ page }) => {
    await page.addInitScript((s) => {
      window.__VISUAL_SCENARIO__ = s;
    }, SCENARIO);
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await page.locator("[data-testid=sidebar]").waitFor();
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);

    const glyphs: Record<string, string | null> = {};
    for (const type of Object.keys(TYPES)) {
      const icon = page.locator(`[data-testid=connection-icon-icons-${type}]`);
      await icon.waitFor();
      glyphs[type] = await icon.getAttribute("data-icon");
    }
    await settle(page);
    await page
      .locator("[data-testid=sidebar]")
      .screenshot({ path: join(DIR, `sidebar--type-icons--${theme}.png`) });

    const ids = Object.values(glyphs);
    expect(new Set(ids).size, JSON.stringify(glyphs)).toBe(ids.length);
    expect(glyphs).toMatchObject({ telnet: "router", vnc: "screen-share", rdp: "laptop" });
    // Not the Connections view's own glyph.
    const view = await page
      .locator("[data-testid=activity-bar-connections]")
      .getAttribute("data-icon");
    expect(ids).not.toContain(view);

    // The jump-host mark is a neutral status glyph, not accent-coloured.
    const badge = page.locator(`[data-testid=connection-jump-badge-${JUMP_ID}]`);
    await expect(badge).toHaveAttribute("aria-label", "Connects via bastion");
    const [colour, secondary, accent] = await badge.evaluate((el) => {
      const root = getComputedStyle(document.documentElement);
      const probe = document.createElement("span");
      document.body.append(probe);
      const resolve = (token: string) => {
        probe.style.color = root.getPropertyValue(token);
        return getComputedStyle(probe).color;
      };
      const out = [
        getComputedStyle(el).color,
        resolve("--text-secondary"),
        resolve("--text-accent"),
      ];
      probe.remove();
      return out;
    });
    expect(colour).toBe(secondary);
    expect(colour).not.toBe(accent);
  });
}
