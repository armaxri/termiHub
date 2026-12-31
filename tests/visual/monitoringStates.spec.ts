/**
 * System monitoring states (#8334, #8335, #8336): each state the backend folds
 * into the `system-monitors` region, pushed through `__visual.setMonitors`, with
 * its status-bar chip and, where the host chip shows, its host menu. A non-live
 * menu leads with its state line (Retry under it where trying again helps),
 * frozen numbers are dimmed in the bar and the menu, and actions that cannot
 * act are hidden. 800x600 and 1280x800. Screenshots and `index.json` land in
 * screens/monitoring-states/ for the usability review loop.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { BUSY_SESSION_ID } from "./harness/interactionIds";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "monitoring-states");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const HOST = "ops@build-box-01";
const id = (testId: string) => `[data-testid="${testId}"]`;
const inBar = (testId: string) => `${id("status-bar")} ${id(testId)}`;

/** A sample with Disk past its warning threshold, so a frozen tone shows. */
const STATS = {
  hostname: "build-box-01",
  uptimeSeconds: 86_400,
  loadAverage: [1.2, 0.9, 0.7],
  cpuUsagePercent: 42.5,
  memoryTotalKb: 16_000_000,
  memoryAvailableKb: 4_000_000,
  memoryUsedPercent: 75.2,
  diskTotalKb: 500_000_000,
  diskUsedKb: 455_000_000,
  diskUsedPercent: 91,
  osInfo: "Linux 6.1",
  swapTotalKb: 4_000_000,
  swapUsedKb: 1_000_000,
  swapUsedPercent: 25,
  netRxBytesPerSec: 1_250_000,
  netTxBytesPerSec: 64_000,
  perCoreCpuPercent: [40, 45, 88, 12],
};

interface MonitorState {
  /** What the reviewer looks for in this state. */
  situation: string;
  /** The entry fields that make the state. */
  entry: Record<string, unknown>;
  /** The status-bar chip that says the state, and text it must carry. */
  chip: { testId: string; text?: RegExp };
  /** The metrics are frozen: dimmed, no threshold tone. */
  frozen?: boolean;
  /** The host menu's state line (`data-state`), or null when live. */
  menu?: { state: string | null; retry: boolean; pause: boolean; refresh: boolean };
}

const live = { status: "live", statusReason: null, paused: false, loading: false, error: null };
const noStats = { stats: null, sampleCount: 0 };

const STATES: Record<string, MonitorState> = {
  live: {
    situation: "A live monitor: numbers in their threshold tones, the menu with no state line.",
    entry: live,
    chip: { testId: "monitoring-cpu" },
    menu: { state: null, retry: false, pause: true, refresh: true },
  },
  stale: {
    situation: "Samples stopped: Stale, dimmed numbers, the menu says they are frozen.",
    entry: { ...live, status: "stale", statusReason: "transport" },
    chip: { testId: "monitoring-stale", text: /Stale/ },
    frozen: true,
    menu: { state: "stale", retry: false, pause: true, refresh: true },
  },
  reconnecting: {
    situation: "The link dropped and is re-dialled: Reconnecting…, dimmed numbers.",
    entry: { ...live, status: "reconnecting", statusReason: "transport" },
    chip: { testId: "monitoring-reconnecting", text: /Reconnecting/ },
    frozen: true,
    menu: { state: "reconnecting", retry: false, pause: true, refresh: true },
  },
  paused: {
    situation: "The user paused collection: Paused, dimmed numbers, Resume in the menu.",
    entry: { ...live, status: "paused", paused: true },
    chip: { testId: "monitoring-paused", text: /Paused/ },
    frozen: true,
    menu: { state: "paused", retry: false, pause: true, refresh: true },
  },
  "offline-transport": {
    situation: "Offline after the reconnect budget: the reason and Retry first, no Pause.",
    entry: { ...live, status: "offline", statusReason: "transport" },
    chip: { testId: "monitoring-retry-btn", text: /Offline — connection lost · Retry/ },
    frozen: true,
    menu: { state: "offline", retry: true, pause: false, refresh: false },
  },
  "offline-parse": {
    situation: "Offline because the remote's output is unreadable: says so, with Retry.",
    entry: { ...live, status: "offline", statusReason: "parse" },
    chip: { testId: "monitoring-retry-btn", text: /remote output unreadable/ },
    frozen: true,
    menu: { state: "offline", retry: true, pause: false, refresh: false },
  },
  "offline-unsupported": {
    situation: "A host with no stats source: muted, no Retry, no Pause or Refresh.",
    entry: { ...live, ...noStats, status: "offline", statusReason: "unsupported" },
    chip: { testId: "monitoring-unsupported", text: /Monitoring unavailable/ },
    menu: { state: "unsupported", retry: false, pause: false, refresh: false },
  },
  waiting: {
    situation: "Connected, first reading on its way: Waiting for stats…",
    entry: { ...live, ...noStats },
    chip: { testId: "monitoring-waiting", text: /Waiting for stats/ },
    menu: { state: "waiting", retry: false, pause: true, refresh: true },
  },
  "unavailable-silent": {
    situation: "Collects fail before the first sample: the reason and Retry, in bar and menu.",
    entry: { ...live, ...noStats, status: "stale", statusReason: "silent" },
    chip: { testId: "monitoring-unavailable", text: /no data from agent/ },
    menu: { state: "unavailable", retry: true, pause: true, refresh: true },
  },
  connecting: {
    situation: "The first connect is in flight: Connecting… with Abort.",
    entry: { ...live, ...noStats, monitorSessionId: null, loading: true, status: "connecting" },
    chip: { testId: "monitoring-loading" },
  },
  "connect-error": {
    situation: "Monitoring failed to start: the failure glyph, a short reason and Retry at rest.",
    entry: {
      ...live,
      ...noStats,
      monitorSessionId: null,
      status: null,
      error: "Permission denied (publickey): cannot open exec channel",
    },
    chip: { testId: "monitoring-error", text: /Monitoring failed · sign-in refused/ },
  },
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with an SSH tab whose monitor is in `entry`'s state. */
async function boot(
  page: Page,
  entry: Record<string, unknown>,
  others: Record<string, unknown>[] = [],
  cpuSeries: number[] = [],
  theme?: "dark" | "light"
): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true, statusBarBusy: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  if (theme) await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.evaluate(
    ({ host, key, stats, patch, extra, cpu }) => {
      const monitor = {
        key,
        host,
        monitorSessionId: "visual-monitor-1",
        stats,
        loading: false,
        error: null,
        status: "live",
        statusReason: null,
        sampleCount: 5,
        paused: false,
        intervalMs: 2000,
        ...patch,
      };
      // A CPU series (#9207) gives View history a shape; otherwise 5 flat samples.
      // History follows the entry's own stats, so a patched Disk shows in it too.
      const sample = monitor.stats ?? stats;
      const shaped = (cpuUsagePercent: number, i: number) => ({
        ...sample,
        cpuUsagePercent,
        netRxBytesPerSec: sample.netRxBytesPerSec * (0.5 + (i % 7) / 7),
      });
      const history = !monitor.stats
        ? []
        : cpu.length > 0
          ? cpu.map((v, i) => ({ sampleCount: i + 1, stats: shaped(v, i) }))
          : [1, 2, 3, 4, 5].map((sampleCount) => ({ sampleCount, stats: sample }));
      window.__visual.setMonitors({
        monitors: {
          [key]: monitor,
          ...Object.fromEntries(extra.map((other) => [String(other.key), other])),
        },
        statsCache: {},
        history: { [key]: history },
      });
      const [user, name] = host.split("@");
      window.__visual.store.getState().addTab(
        host,
        "ssh",
        {
          type: "ssh",
          config: { host: name, port: 22, username: user, authMethod: "password" },
        },
        { contentType: "terminal", sessionId: key }
      );
    },
    { host: HOST, key: BUSY_SESSION_ID, stats: STATS, patch: entry, extra: others, cpu: cpuSeries }
  );
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      [
        ...Object.entries(STATES).flatMap(([name, state]) =>
          (state.menu ? ["bar", "menu"] : ["bar"]).map((view) => ({
            name: `${name}--${view}`,
            situation: state.situation,
            screenshots: WINDOWS.map((w) => `${name}--${view}--${w.width}x${w.height}.png`),
          }))
        ),
        {
          name: "background-attention--bar",
          situation:
            "A background host's monitor went offline: its amber toast, named deploy@build-box-01 " +
            "since the front tab is on the same machine, and the amber monitoring-attention chip " +
            "(#9206, #9342).",
          screenshots: WINDOWS.map((w) => `background-attention--bar--${w.width}x${w.height}.png`),
        },
        {
          name: "history--dialog",
          situation:
            "View history with 45 readings at 2 s: the span, each scale, latest/peak/avg, " +
            "and the CPU read-out on a point (#9207). Disk 91% is amber in its header, " +
            "in the amber zone, with the legend under the span (#9341, #9937).",
          screenshots: WINDOWS.map((w) => `history--dialog--${w.width}x${w.height}.png`),
        },
        {
          name: "history--critical",
          situation:
            "View history with Disk at 97%: the header is red, past the 95% guide (#9341), " +
            "and its line is red in the red zone; CPU climbs into the amber zone and its line " +
            "turns amber there. One 90% label beside the plot, 100% and 0% on the axis (#9937).",
          screenshots: WINDOWS.map((w) => `history--critical--${w.width}x${w.height}.png`),
        },
        {
          name: "history--critical--light",
          situation: "The history--critical capture in the light theme (#9937).",
          screenshots: WINDOWS.map((w) => `history--critical--light--${w.width}x${w.height}.png`),
        },
        {
          name: "history--paused",
          situation:
            "View history of a paused monitor: the menu's Paused line on top, neutral charts, " +
            "the span and axis dated from the last reading, never 'now' (#9341).",
          screenshots: WINDOWS.map((w) => `history--paused--${w.width}x${w.height}.png`),
        },
      ],
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`monitoring states at ${size}`, () => {
    test.use({ viewport });

    for (const [name, state] of Object.entries(STATES)) {
      test(name, async ({ page }) => {
        await boot(page, state.entry);
        const chip = page.locator(inBar(state.chip.testId)).first();
        await chip.waitFor({ state: "attached" });
        if (state.chip.text) await expect(chip).toHaveText(state.chip.text);

        // #8335: every state whose numbers stopped is dimmed, no threshold tone.
        if (state.entry.stats !== null) {
          const disk = page.locator(inBar("monitoring-disk")).first();
          await disk.waitFor({ state: "attached" });
          const dimmed = await disk.evaluate((el) =>
            el.classList.contains("monitoring-status__stat--stale")
          );
          expect.soft(dimmed, `${name}: Disk dimmed`).toBe(!!state.frozen);
        }
        // #8336: a failed start says why at rest, with the failure glyph.
        if (name === "connect-error") {
          await expect(page.locator(inBar("monitoring-error-icon"))).toHaveClass(
            /ui-meaning-tone--failure/
          );
          await expect(page.locator(inBar("monitoring-retry-btn"))).toBeVisible();
        }
        await settle(page);
        await page.screenshot({ path: join(DIR, `${name}--bar--${size}.png`) });

        if (!state.menu) return;
        await page.locator(inBar("monitoring-host")).first().click();
        const menu = page.locator(id("monitoring-menu"));
        await menu.waitFor();
        const line = menu.locator(id("monitoring-menu-state"));
        if (state.menu.state === null) {
          await expect(line).toHaveCount(0);
        } else {
          // #8334: the state leads the menu, Retry right under it.
          await expect(line).toHaveAttribute("data-state", state.menu.state);
          const order = await menu.evaluate((el) =>
            Array.from(el.querySelectorAll("[data-testid]"))
              .map((e) => e.getAttribute("data-testid"))
              .filter((t) =>
                [
                  "monitoring-menu-state",
                  "monitoring-retry-btn",
                  "monitoring-sparklines",
                  "monitoring-pause-btn",
                  "monitoring-resume-btn",
                  "monitoring-stop",
                ].includes(t ?? "")
              )
          );
          expect.soft(order[0], `${name}: state line first`).toBe("monitoring-menu-state");
          if (state.menu.retry) {
            expect.soft(order[1], `${name}: Retry under it`).toBe("monitoring-retry-btn");
          }
        }
        await expect(menu.locator(id("monitoring-retry-btn"))).toHaveCount(
          state.menu.retry ? 1 : 0
        );
        await expect(
          menu.locator(`${id("monitoring-pause-btn")}, ${id("monitoring-resume-btn")}`)
        ).toHaveCount(state.menu.pause ? 1 : 0);
        await expect(menu.locator(id("monitoring-refresh-trigger"))).toHaveCount(
          state.menu.refresh ? 1 : 0
        );
        // #8441: with no numbers yet, Pause never promises to keep them.
        if (state.entry.stats === null) {
          await expect(menu).not.toContainText("Keep the numbers");
        }
        // Frozen bars are neutral: no amber for Disk 91%.
        const bars = menu.locator(id("monitoring-sparklines"));
        if (state.frozen) {
          await expect(bars).toHaveAttribute("data-frozen", "true");
          await expect(bars.locator(".ui-progress--warning, .ui-progress--critical")).toHaveCount(
            0
          );
          // #8441: the network lines dim with the bars, never live accent.
          const lines = bars.locator(".metric-sparkline");
          await expect(lines.first()).toBeAttached();
          for (const line of await lines.all()) {
            await expect(line).toHaveAttribute("data-frozen", "true");
          }
        } else if (state.entry.stats !== null) {
          await expect(
            bars.locator(".ui-progress--warning, .ui-progress--critical").first()
          ).toBeAttached();
        }
        if (name === "live") {
          // #9205: one scale. Disk 91% is amber in the chip and in the bar, Mem
          // 75% plain in both, and the legend states the bands the chip uses.
          await expect(page.locator(inBar("monitoring-disk")).first()).toHaveClass(
            /monitoring-status__stat--warning/
          );
          await expect(page.locator(inBar("monitoring-mem")).first()).toHaveClass(
            /monitoring-status__stat--normal/
          );
          const diskRow = menu.locator(id("monitoring-metric-disk"));
          await expect(diskRow.locator(".ui-progress--warning")).toHaveCount(1);
          await expect(
            menu.locator(id("monitoring-metric-memory")).locator(".ui-progress--warning")
          ).toHaveCount(0);
          await expect(menu.locator(id("monitoring-thresholds"))).toHaveText(
            "Amber from 90%Red from 95%"
          );
          // #9209: the Disk row names its filesystem.
          await expect(diskRow).toContainText("Disk (/)");
        }
        await settle(page);
        await page.screenshot({ path: join(DIR, `${name}--menu--${size}.png`) });
      });
    }

    // #9207: View history says its span, its scales, peak and average, and
    // reads out a point from the keyboard.
    test("history dialog", async ({ page }) => {
      const cpu = Array.from({ length: 45 }, (_, i) => (i === 30 ? 92 : 20 + ((i * 7) % 30)));
      await boot(page, { ...live, sampleCount: cpu.length }, [], cpu);
      await page.locator(inBar("monitoring-host")).first().click();
      await page.locator(id("monitoring-history-open")).click();
      const panel = page.locator(id("monitoring-history-panel"));
      await panel.waitFor();
      await expect(panel.locator(id("monitoring-history-span"))).toHaveText(
        "Last 1 min 30 s · every 2 s"
      );
      // #9341: one spelling for the span and the axis start.
      await expect(panel.locator(id("monitoring-history-cpu-axis-start"))).toHaveText(
        "1 min 30 s ago"
      );
      await expect(panel.locator(id("monitoring-history-cpu-axis-end"))).toHaveText("now");
      // #9341: Disk 91% is amber, as in the menu, under the 90% and 95% guides.
      await expect(panel.locator(id("monitoring-history-disk-value"))).toHaveClass(
        /ui-progress--warning/
      );
      // #9937: amber and red zones; the default 90% and 95% share one label beside the plot.
      await expect(panel.locator(id("monitoring-history-disk-guide-warning"))).toHaveCount(1);
      await expect(panel.locator(id("monitoring-history-disk-guide-critical"))).toHaveCount(1);
      await expect(panel.locator(id("monitoring-history-disk-guide-label-warning"))).toHaveText(
        "90%"
      );
      await expect(panel.locator(id("monitoring-history-disk-guide-label-critical"))).toHaveCount(
        0
      );
      await expect(panel.locator(id("monitoring-history-disk-scale-min"))).toHaveText("0%");
      await expect(panel.locator(id("monitoring-history-netRx-guide-warning"))).toHaveCount(0);
      await expect(panel.locator(id("monitoring-thresholds"))).toHaveText(
        "Amber from 90%Red from 95%"
      );
      await expect(panel.locator(id("monitoring-history-cpu"))).toContainText("peak 92%");
      await expect(panel.locator(id("monitoring-history-cpu-scale"))).toHaveText("100%");
      await expect(panel.locator(id("monitoring-history-netRx-scale"))).toHaveText(/^max /);
      await expect(panel.locator(id("monitoring-history-cpu-summary"))).toContainText(
        "CPU over the last 1 min 30 s"
      );
      const chart = panel.locator(id("monitoring-history-cpu-chart"));
      await chart.focus();
      await page.keyboard.press("Home");
      for (let i = 0; i < 30; i += 1) await page.keyboard.press("ArrowRight");
      await expect(panel.locator(id("monitoring-history-cpu-readout"))).toHaveText(
        "CPU 92% · 28 s ago"
      );
      await settle(page);
      await page.screenshot({ path: join(DIR, `history--dialog--${size}.png`) });
    });

    // #9341: a critical reading is red in the header, past the critical guide.
    // #9937: the line is red in the red zone; CPU climbs through the amber one.
    for (const theme of ["dark", "light"] as const) {
      const suffix = theme === "dark" ? "" : "--light";
      test(`history dialog critical ${theme}`, async ({ page }) => {
        const cpu = Array.from({ length: 45 }, (_, i) =>
          i < 37 ? 20 + ((i * 7) % 30) : 60 + (i - 37) * 5
        );
        await boot(
          page,
          { ...live, sampleCount: cpu.length, stats: { ...STATS, diskUsedPercent: 97 } },
          [],
          cpu,
          theme
        );
        await page.locator(inBar("monitoring-host")).first().click();
        await page.locator(id("monitoring-history-open")).click();
        const panel = page.locator(id("monitoring-history-panel"));
        await panel.waitFor();
        await expect(panel.locator(id("monitoring-history-disk-value"))).toHaveClass(
          /ui-progress--critical/
        );
        await expect(panel.locator(id("monitoring-history-memory-value"))).not.toHaveClass(
          /ui-progress--/
        );
        await expect(panel.locator(id("monitoring-history-disk-scale"))).toHaveText("100%");
        await expect(panel.locator(id("monitoring-history-disk-scale-min"))).toHaveText("0%");
        await settle(page);
        await page.screenshot({ path: join(DIR, `history--critical${suffix}--${size}.png`) });
      });
    }

    // #9341: a paused monitor's history says so, frozen, and never "now".
    test("history dialog paused", async ({ page }) => {
      const cpu = Array.from({ length: 45 }, (_, i) => 20 + ((i * 7) % 30));
      await boot(
        page,
        { ...live, status: "paused", paused: true, sampleCount: cpu.length },
        [],
        cpu
      );
      await page.locator(inBar("monitoring-host")).first().click();
      await page.locator(id("monitoring-history-open")).click();
      const panel = page.locator(id("monitoring-history-panel"));
      await panel.waitFor();
      const line = panel.locator(id("monitoring-history-state"));
      await expect(line).toHaveAttribute("data-state", "paused");
      await expect(line).toContainText("numbers frozen at the last reading");
      await expect(panel.locator(id("monitoring-history-span"))).toHaveText(
        /^1 min 30 s ending \d+ s ago · every 2 s$/
      );
      await expect(panel.locator(id("monitoring-history-cpu-axis-end"))).toHaveText(/^\d+ s ago$/);
      for (const spark of await panel.locator(".metric-sparkline").all()) {
        await expect(spark).toHaveAttribute("data-frozen", "true");
      }
      await expect(panel.locator(id("monitoring-history-disk-value"))).not.toHaveClass(
        /ui-progress--warning/
      );
      await expect(panel.locator(id("monitoring-history-disk-guide-warning"))).toHaveClass(
        /ui-progress--neutral/
      );
      await settle(page);
      await page.screenshot({ path: join(DIR, `history--paused--${size}.png`) });
    });

    // #9206: a background host that goes offline gets the attention chip.
    test("background host needs a look", async ({ page }) => {
      await boot(page, live, [
        {
          key: "visual-background-host",
          host: "deploy@build-box-01",
          monitorSessionId: "visual-background-host",
          stats: STATS,
          loading: false,
          error: null,
          status: "offline",
          statusReason: "transport",
          sampleCount: 5,
          paused: false,
          intervalMs: 2000,
        },
      ]);
      const chip = page.locator(inBar("monitoring-attention")).first();
      await expect(chip).toContainText("1 host needs a look");
      // #9342: the front tab is on the same machine, so the alert names the
      // user too, and an offline monitor is amber on the toast and the dot.
      const alert = page.locator(id("host-alert")).first();
      await expect(alert).toContainText("deploy@build-box-01: host monitoring is offline");
      await expect(alert).toHaveAttribute("data-type", "warning");
      await expect(page.locator(inBar("monitoring-attention-dot"))).toHaveClass(
        /attention-mark--notice/
      );
      await settle(page);
      await page.screenshot({ path: join(DIR, `background-attention--bar--${size}.png`) });
    });
  });
}
