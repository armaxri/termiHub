/**
 * Open connections' Monitoring and HTTP monitors sections in their problem
 * states (#9340): a host monitor that connects, reconnects, cannot collect, is
 * offline or failed to start says so in the status bar's words (never a green
 * "connected"), a failed start is listed with its reason and Retry, Stop is
 * secondary, and an HTTP monitor row is titled by its name with why it is
 * down and an Open action. 800x600 and 1280x800, dark. Screenshots and
 * `index.json` land in screens/open-connections-monitors/ for the usability
 * review loop.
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
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "open-connections-monitors");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const id = (testId: string) => `[data-testid="${testId}"]`;
const STAMP = Date.parse("2026-12-26T10:00:00Z");

const STATS = {
  hostname: "build-box-01",
  uptimeSeconds: 86_400,
  loadAverage: [1.2, 0.9, 0.7],
  cpuUsagePercent: 42.5,
  memoryTotalKb: 16_000_000,
  memoryAvailableKb: 4_000_000,
  memoryUsedPercent: 75.2,
  diskTotalKb: 500_000_000,
  diskUsedKb: 300_000_000,
  diskUsedPercent: 60,
  osInfo: "Linux 6.1",
  swapTotalKb: 4_000_000,
  swapUsedKb: 1_000_000,
  swapUsedPercent: 25,
  netRxBytesPerSec: 1_250_000,
  netTxBytesPerSec: 64_000,
  perCoreCpuPercent: [40, 45],
};

const base = {
  monitorSessionId: "set-below",
  stats: STATS,
  loading: false,
  error: null,
  status: "live",
  statusReason: null,
  sampleCount: 5,
  paused: false,
  intervalMs: 2000,
};

/** One host monitor per state, and the chip word and reason its row must show. */
const HOSTS = [
  { key: "m-live", host: "ops@build-box-01", patch: {}, word: "Live", reason: null },
  {
    key: "m-connecting",
    host: "ops@db-primary",
    patch: { monitorSessionId: null, stats: null, loading: true, status: "connecting" },
    word: "Connecting",
    reason: null,
  },
  {
    key: "m-reconnecting",
    host: "ops@edge-gateway",
    patch: { status: "reconnecting", statusReason: "transport" },
    word: "Reconnecting",
    reason: "numbers frozen at the last reading",
  },
  {
    key: "m-unavailable",
    host: "pi@sensor-hub",
    patch: { stats: null, sampleCount: 0, status: "stale", statusReason: "silent" },
    word: "Unavailable",
    reason: "no data from agent",
  },
  {
    key: "m-offline",
    host: "ops@backup-nas",
    patch: { status: "offline", statusReason: "transport" },
    word: "Offline",
    reason: "connection lost",
  },
  {
    key: "m-failed",
    host: "deploy@staging-web",
    patch: {
      monitorSessionId: null,
      stats: null,
      sampleCount: 0,
      status: null,
      error: "Permission denied (publickey): cannot open exec channel",
    },
    word: "Failed",
    reason: "sign-in refused",
  },
] as const;

const check = (id: string, url: string, ok: boolean, extra: Record<string, unknown> = {}) => ({
  config: {
    id,
    url,
    intervalMs: 30_000,
    method: "GET",
    expectedStatus: 200,
    timeoutMs: 5000,
    ...extra,
  },
  running: true,
  paused: false,
  lastResult: {
    monitorId: id,
    statusCode: ok ? 200 : 503,
    latencyMs: 42,
    ok,
    timestampMs: STAMP,
  },
});

/** HTTP monitors: a named one that is down, an unnamed one that is up, one stopped after a failure. */
const HTTP = [
  check("shop", "http://127.0.0.1:65381/shop/health", false, { name: "Shop health" }),
  check("api", "https://api.staging.example.com/v2/health", true),
  {
    ...check("docs", "https://docs.example.com/status", false, { name: "Docs site" }),
    running: false,
  },
];

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot, seed the monitors and HTTP monitors, open Open connections. */
async function openModal(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true, statusBarBusy: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(
    ({ hosts, base, http }) => {
      window.__visual.setMonitors({
        monitors: Object.fromEntries(
          hosts.map((h) => [
            h.key,
            { ...base, key: h.key, host: h.host, monitorSessionId: h.key, ...h.patch },
          ])
        ),
        statsCache: {},
      });
      // Checked just now, so none reads as overdue.
      const now = Date.now();
      const fresh = http.map((m) => ({ ...m, lastResult: { ...m.lastResult, timestampMs: now } }));
      window.__visual.store.setState({ httpMonitors: fresh } as never);
    },
    { hosts: HOSTS, base, http: HTTP }
  );
  await page.locator(id("activity-bar-settings")).click();
  await page.locator(id("settings-menu-open-connections")).click();
  await page.locator(id(`open-connections-monitor-${HOSTS[0].key}`)).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      [
        {
          name: "monitoring",
          situation:
            "Six host monitors: live, connecting, reconnecting, unavailable, offline and " +
            "failed to start. Which need you, why, and what helps?",
          screenshots: WINDOWS.map((w) => `monitoring--${w.width}x${w.height}.png`),
        },
        {
          name: "monitoring-menu",
          situation:
            "The unavailable host's … menu: what can you do about it, and how do you " +
            "change how often it refreshes?",
          screenshots: WINDOWS.map((w) => `monitoring-menu--${w.width}x${w.height}.png`),
        },
        {
          name: "http-monitors",
          situation:
            "HTTP monitors: one down, one up, one stopped after a failed check. Which is " +
            "which by name, why is it down, and open it.",
          screenshots: WINDOWS.map((w) => `http-monitors--${w.width}x${w.height}.png`),
        },
      ],
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`open connections monitors at ${size}`, () => {
    test.use({ viewport, colorScheme: "dark" });

    test("monitoring rows", async ({ page }) => {
      await openModal(page);
      for (const host of HOSTS) {
        const row = page.locator(id(`open-connections-monitor-${host.key}`));
        await expect(row, `${host.key} listed`).toBeVisible();
        const chip = row.locator(id("oc-row-badge"));
        await expect.soft(chip, `${host.key} chip`).toHaveText(host.word);
        if (host.word !== "Live") {
          await expect.soft(chip, `${host.key} not green`).not.toHaveClass(/--connected/);
        }
        const reason = row.locator(id("oc-row-reason"));
        if (host.reason === null) await expect.soft(reason).toHaveCount(0);
        else await expect.soft(reason, `${host.key} reason`).toHaveText(host.reason);
        // Stop, secondary, never a red Kill.
        const stop = row.locator(id(`monitor-kill-${host.key}`));
        await expect.soft(stop).toHaveText("Stop");
        await expect.soft(stop).not.toHaveClass(/ui-btn--danger/);
      }
      const first = page.locator(id(`open-connections-monitor-${HOSTS[0].key}`));
      await first.scrollIntoViewIfNeeded();
      await settle(page);
      await page.screenshot({ path: join(DIR, `monitoring--${size}.png`) });
      // Retry where trying again helps, as in the host menu, in the row's
      // shared "…" menu (#9353), which opens inside the dialog with focus.
      for (const key of ["m-unavailable", "m-offline", "m-failed", "m-live"]) {
        await page.locator(id(`monitor-more-${key}`)).click();
        const menu = page.locator(id(`monitor-menu-${key}`));
        await expect(menu).toBeVisible();
        expect
          .soft(await menu.evaluate((el) => !!el.closest(".ui-modal")), `${key} menu in dialog`)
          .toBe(true);
        expect
          .soft(await menu.evaluate((el) => el.contains(document.activeElement)), `${key} focus`)
          .toBe(true);
        const retry = page.locator(id(`monitor-retry-${key}`));
        if (key === "m-live") await expect.soft(retry).toHaveCount(0);
        else await expect.soft(retry).toBeVisible();
        await expect.soft(menu.locator(id(`monitor-menu-stop-${key}`))).toBeVisible();
        if (key === "m-unavailable") {
          await settle(page);
          await page.screenshot({ path: join(DIR, `monitoring-menu--${size}.png`) });
        }
        // No tooltip may show over the open menu: one would be the top layer
        // and take the Escape meant for the menu (run 52060321434 lost one).
        expect
          .soft(await page.locator('[role="tooltip"]').count(), `${key} no tooltip over menu`)
          .toBe(0);
        await page.keyboard.press("Escape");
        await expect(menu, `${key} menu closes on the first Escape`).toHaveCount(0);
      }
    });

    test("http monitor rows", async ({ page }) => {
      await openModal(page);
      const section = page.locator(id("open-connections-http-monitors-section"));
      await section.scrollIntoViewIfNeeded();
      const shop = page.locator(id("open-connections-http-monitor-shop"));
      await expect(shop.locator(".oc-row__name")).toHaveText("Shop health");
      await expect.soft(shop).not.toContainText("127.0.0.1");
      await expect.soft(shop.locator(id("oc-row-badge"))).toHaveText("Down");
      await expect.soft(shop.locator(id("oc-row-reason"))).toHaveText("HTTP 503, expected 200");
      await expect.soft(shop.locator(id("http-monitor-open-shop"))).toHaveText("Open");
      await expect
        .soft(shop.locator(id("http-monitor-stop-shop")))
        .not.toHaveClass(/ui-btn--danger/);
      const docs = page.locator(id("open-connections-http-monitor-docs"));
      await expect.soft(docs.locator(id("oc-row-reason"))).toHaveText("HTTP 503, expected 200");
      const api = page.locator(id("open-connections-http-monitor-api"));
      await expect
        .soft(api.locator(".oc-row__name"))
        .toHaveText("api.staging.example.com/v2/health");
      await expect.soft(api.locator(id("oc-row-reason"))).toHaveCount(0);
      await settle(page);
      await page.screenshot({ path: join(DIR, `http-monitors--${size}.png`) });

      // Its run items in the shared "…" menu (#9353), inside the dialog.
      await shop.locator(id("http-monitor-more-shop")).click();
      const menu = page.locator(id("http-monitor-menu-shop"));
      await expect(menu).toBeVisible();
      expect.soft(await menu.evaluate((el) => !!el.closest(".ui-modal"))).toBe(true);
      await expect.soft(menu.locator(id("http-monitor-menu-open-shop"))).toBeVisible();
      await expect.soft(menu.locator(id("http-monitor-menu-stop-shop"))).toBeVisible();
      // Escape only once the menu holds focus, as a person presses it, and
      // with no tooltip over it: one would be the top layer and take the
      // Escape meant for the menu. Run 52253620493 lost one here with nothing
      // else wrong; a recurrence now names which of the two it was.
      await expect
        .poll(() => menu.evaluate((el) => el.contains(document.activeElement)), {
          message: "shop menu holds focus",
        })
        .toBe(true);
      expect
        .soft(await page.locator('[role="tooltip"]').count(), "shop no tooltip over menu")
        .toBe(0);
      await page.keyboard.press("Escape");
      await expect(menu, "shop menu closes on the first Escape").toHaveCount(0);

      // Open shows the monitor's page and closes the dialog.
      await shop.locator(id("http-monitor-open-shop")).click();
      await expect(page.locator(id("open-connections-http-monitors-section"))).toHaveCount(0);
    });
  });
}
