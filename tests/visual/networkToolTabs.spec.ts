/**
 * #6832: network tool tabs name what they ran against. Two pings, to
 * `db1.example.com` and `gateway.lan`, leave a strip reading
 * `Ping: db1.example.com | Ping: gateway.lan`, never `Ping | Ping`. A quick
 * action focuses an idle tab of its tool instead of opening another, and
 * opens a new tab once every tab of that tool holds a run. Screenshots and
 * `index.json` land in screens/network-tool-tabs/ for review.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "network-tool-tabs");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const NAME = "two-ping-tabs";
const SITUATION = "Two finished pings, each tab named after its host, with the second tab active.";
const KEPT = "ping-results-kept";
const KEPT_SITUATION =
  "A finished ping after switching to a DNS lookup tab and back: host, graph and stats are kept.";
const ZOOMED = "ping-zoomed";
const ZOOMED_SITUATION =
  "A ping's tab zoomed: the zoom shows the live run (host, graph, stats, Stop), not an empty copy.";
const RUN_STATES = "ping-run-states";
const RUN_STATES_SITUATION =
  "Three ping tabs (#7088): db1 shown and pinging until stopped, gateway failed, nas finished " +
  "while hidden. Each tab marks its run: running, failed, done.";
const id = (testId: string) => `[data-testid="${testId}"]`;
/** `testId` inside the shown tool tab; hidden tool tabs stay mounted (#6871). */
const shown = (testId: string) =>
  `.network-diagnostic:not(.network-diagnostic--hidden) ${id(testId)}`;
const TABS = '[data-testid=tab-bar] [role="tab"]';

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true, answers: { network_ping_start: "task-1" } };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => {
    const store = window.__visual.store.getState() as unknown as {
      setSidebarView(view: string): void;
    };
    store.setSidebarView("network-tools");
    window.__visual.applyTheme(t);
  }, theme);
  await page.locator(id("network-quick-action-ping")).waitFor();
}

/** Press the sidebar's Ping quick action, ping `host` and let the run finish. */
async function pingFromQuickAction(page: Page, host: string): Promise<void> {
  await page.locator(id("network-quick-action-ping")).click();
  await page.locator(shown("ping-host")).fill(host);
  await page.locator(shown("ping-start")).click();
  await page.evaluate(() =>
    window.__visual.emit("network-ping-complete", {
      taskId: "task-1",
      canceled: false,
      stats: {
        sent: 4,
        received: 4,
        lossPercent: 0,
        minMs: 11.8,
        avgMs: 12.4,
        maxMs: 13.1,
        jitterMs: 0.5,
      },
    })
  );
  await page.locator(shown("ping-start")).waitFor();
  // Start resting after the run, never a success flash (#6886).
  await expect(page.locator(shown("ping-start"))).not.toHaveClass(/ui-btn--success/);
}

async function tabTitles(page: Page): Promise<string[]> {
  return page
    .locator(TABS)
    .evaluateAll((tabs) => tabs.map((t) => t.getAttribute("aria-label") ?? t.textContent ?? ""));
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      [
        [NAME, SITUATION],
        [KEPT, KEPT_SITUATION],
        [ZOOMED, ZOOMED_SITUATION],
        [RUN_STATES, RUN_STATES_SITUATION],
      ].map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test(`ping tabs are named after their hosts at ${size}, ${theme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await boot(page, theme);

      // An idle Ping tab is focused again, not doubled.
      await page.locator(id("network-quick-action-ping")).click();
      await page.locator(shown("ping-host")).waitFor();
      await page.locator(id("network-quick-action-ping")).click();
      await expect(page.locator(TABS)).toHaveCount(1);

      await page.locator(shown("ping-host")).fill("db1.example.com");
      await page.locator(shown("ping-start")).click();
      await expect(page.locator(TABS).first()).toContainText("db1");

      // That tab holds a run now, so the quick action opens a second one.
      await pingFromQuickAction(page, "gateway.lan");
      await expect(page.locator(TABS)).toHaveCount(2);
      const titles = await tabTitles(page);
      expect(titles.join(" | ")).toMatch(/Ping: db1.*\|.*Ping: gateway/su);

      await settle(page);
      await page.screenshot({ path: join(DIR, `${NAME}--${size}--${theme}.png`) });
    });

    test(`a ping's results survive a tab switch at ${size}, ${theme} (#6871)`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await boot(page, theme);

      await page.locator(id("network-quick-action-ping")).click();
      await page.locator(shown("ping-host")).fill("db1.example.com");
      await page.locator(shown("ping-start")).click();
      await page.locator(shown("ping-stop")).waitFor();
      for (const seq of [1, 2, 3]) {
        await page.evaluate(
          (n) =>
            window.__visual.emit("network-ping-result", {
              taskId: "task-1",
              result: { seq: n, latencyMs: 11 + n, ttl: 56, timedOut: false, tcpFallback: false },
            }),
          seq
        );
      }
      await expect(page.locator(shown("ping-stats"))).toContainText("3 received");
      // The chart reads like View history (#10074): latest · peak · avg on its
      // header, no cursor legend, and no point read out at rest.
      await expect(page.locator(`${shown("ping-chart")} .u-legend`)).toHaveCount(0);
      await expect(page.locator(shown("latency-chart-stats"))).toHaveText(
        "14ms · peak 14ms · avg 13ms"
      );
      await expect(page.locator(shown("latency-chart-readout"))).toHaveText("");

      // Another tool's tab takes the panel; the ping tab is hidden, not unmounted.
      await page.locator(id("network-quick-action-dns-lookup")).click();
      await page.locator(shown("dns-hostname")).waitFor();
      // A reply that arrives while the tab is hidden still lands.
      await page.evaluate(() =>
        window.__visual.emit("network-ping-result", {
          taskId: "task-1",
          result: { seq: 4, latencyMs: 13, ttl: 56, timedOut: false, tcpFallback: false },
        })
      );

      await page.locator(TABS).filter({ hasText: "db1" }).click();
      await expect(page.locator(shown("ping-host"))).toHaveValue("db1.example.com");
      await expect(page.locator(shown("ping-chart"))).toBeVisible();
      await expect(page.locator(shown("ping-stats"))).toContainText("4 received");
      await expect(page.locator(shown("ping-stop"))).toBeVisible();

      await settle(page);
      await page.screenshot({ path: join(DIR, `${KEPT}--${size}--${theme}.png`) });
    });

    test(`zooming a ping shows its live run at ${size}, ${theme} (#6873)`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await boot(page, theme);
      const reply = (seq: number) =>
        page.evaluate(
          (n) =>
            window.__visual.emit("network-ping-result", {
              taskId: "task-1",
              result: { seq: n, latencyMs: 11 + n, ttl: 56, timedOut: false, tcpFallback: false },
            }),
          seq
        );
      const zoomTo = (tabId: string | null) =>
        page.evaluate((t) => {
          const store = window.__visual.store.getState() as unknown as {
            setZoomedTabId(id: string | null): void;
          };
          store.setZoomedTabId(t);
        }, tabId);

      await page.locator(id("network-quick-action-ping")).click();
      // The tool still takes focus when it opens, though it renders into its own element.
      await expect(page.locator(shown("ping-host"))).toBeFocused();
      await page.locator(shown("ping-host")).fill("db1.example.com");
      await page.locator(shown("ping-start")).click();
      await page.locator(shown("ping-stop")).waitFor();
      for (const seq of [1, 2, 3]) await reply(seq);
      await expect(page.locator(shown("ping-stats"))).toContainText("3 received");

      const tabId = await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          tabContent: Record<string, { contentType: string }>;
        };
        return Object.entries(state.tabContent).find(
          ([, c]) => c.contentType === "network-diagnostic"
        )![0];
      });

      // The zoom shows the same live tool: host, graph, stats, and the run keeps going.
      await zoomTo(tabId);
      const overlay = page.locator(id("zoom-overlay"));
      await expect(overlay.locator(id("ping-host"))).toHaveValue("db1.example.com");
      await expect(overlay.locator(id("ping-chart"))).toBeVisible();
      await expect(overlay.locator(id("ping-stop"))).toBeVisible();
      await reply(4);
      await expect(overlay.locator(id("ping-stats"))).toContainText("4 received");
      // One instance of the tool, not a second copy behind the overlay.
      await expect(page.locator(id("ping-host"))).toHaveCount(1);
      await settle(page);
      await page.screenshot({ path: join(DIR, `${ZOOMED}--${size}--${theme}.png`) });

      // Unzoomed, the tab still holds the run, with the reply that came in while zoomed.
      await zoomTo(null);
      await expect(overlay).toHaveCount(0);
      await expect(page.locator(shown("ping-host"))).toHaveValue("db1.example.com");
      await expect(page.locator(shown("ping-stats"))).toContainText("4 received");
      await expect(page.locator(shown("ping-stop"))).toBeVisible();
    });
  }
}

/**
 * #7088: a tool tab marks its run. An endless ping in a background tab ran
 * unseen; now its tab shows a running mark, a failed run a failed mark and a
 * run that finished while hidden a done mark until its tab is shown.
 */
for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test(`ping tabs mark their runs at ${size}, ${theme} (#7088)`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await boot(page, theme);
      const startPing = async (host: string, taskId: string, count?: number) => {
        await page.evaluate((t) => {
          window.__VISUAL_SCENARIO__!.answers!.network_ping_start = t;
        }, taskId);
        await page.locator(id("network-quick-action-ping")).click();
        await page.locator(shown("ping-host")).fill(host);
        if (count) await page.locator(shown("ping-count")).fill(String(count));
        await page.locator(shown("ping-start")).click();
        await page.locator(shown("ping-stop")).waitFor();
      };
      const tab = (host: string) => page.locator(TABS).filter({ hasText: host });
      const mark = (host: string) => tab(host).locator(".tab__state-dot");

      await startPing("db1.example.com", "task-1");
      // An endless ping says so, with Stop beside it.
      await expect(page.locator(shown("ping-running"))).toHaveText(
        "Pinging db1.example.com until stopped…"
      );
      await expect(mark("db1")).toHaveClass(/tab__state-dot--connecting/u);

      await startPing("gateway.lan", "task-2");
      await page.evaluate(() =>
        window.__visual.emit("network-ping-error", {
          taskId: "task-2",
          error: "Could not resolve host gateway.lan",
        })
      );
      await expect(mark("gateway")).toHaveClass(/tab__state-dot--failed/u);

      await startPing("nas.lan", "task-3", 4);
      await tab("db1").click();
      await page.evaluate(() =>
        window.__visual.emit("network-ping-complete", {
          taskId: "task-3",
          canceled: false,
          stats: {
            sent: 4,
            received: 4,
            lossPercent: 0,
            minMs: 1.2,
            avgMs: 1.4,
            maxMs: 1.7,
            jitterMs: 0.2,
          },
        })
      );
      await expect(mark("nas")).toHaveClass(/tab__state-dot--finished/u);
      await expect(mark("db1")).toHaveClass(/tab__state-dot--connecting/u);
      expect(await tabTitles(page)).toEqual([
        "Ping: db1.example.com, running",
        "Ping: gateway.lan, failed",
        "Ping: nas.lan, done",
      ]);

      await settle(page);
      await page.screenshot({ path: join(DIR, `${RUN_STATES}--${size}--${theme}.png`) });

      // Seen, a finished run needs no mark; a failure keeps its own.
      await tab("nas").click();
      await expect(mark("nas")).toHaveCount(0);
      await expect(mark("gateway")).toHaveClass(/tab__state-dot--failed/u);
    });
  }
}

/**
 * #6895: an IP's first dot looked lost in its tab (`Ping: 192168.1.10`). The
 * title text was whole; the UI font kerned `2.1` so tight that the dot all
 * but vanished at tab size. The title is drawn in tabular figures now: each
 * dot must add clear room between its digits.
 */
test("an IP address in a tab title keeps every dot visible (#6895)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await boot(page, "dark");
  await pingFromQuickAction(page, "192.168.1.10");
  const title = page.locator(`${TABS} .tab__title`).first();
  await expect(title).toHaveText("Ping: 192.168.1.10");
  await settle(page);
  const measured = await title.evaluate((el) => {
    // The room each dot adds: the title's text with and without its dots,
    // drawn in the title's own style, with the given figures.
    const perDot = (figures: string) => {
      const probe = document.createElement("span");
      probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font-variant-numeric:${figures}`;
      el.parentElement!.appendChild(probe);
      const width = (text: string) => {
        probe.textContent = text;
        return probe.getBoundingClientRect().width;
      };
      const text = el.textContent ?? "";
      const added = (width(text) - width(text.replace(/\./gu, ""))) / 3;
      probe.remove();
      return added;
    };
    return {
      numeric: getComputedStyle(el).fontVariantNumeric,
      tabular: perDot("tabular-nums"),
      kerned: perDot("normal"),
    };
  });
  expect(measured.numeric).toBe("tabular-nums");
  // Kerned tight, a dot added about 1.6px on macOS and vanished between `2`
  // and `1`; with tabular figures the digits keep their side bearings around
  // it. The absolute room depends on the platform font (about 1.9px on Linux
  // CI), so the floor is loose; the gap to the kerned rendering is the real
  // regression signal.
  const detail = JSON.stringify(measured);
  expect(measured.tabular, detail).toBeGreaterThanOrEqual(1.5);
  expect(measured.tabular - measured.kerned, detail).toBeGreaterThanOrEqual(0.5);
  await page
    .locator(id("tab-bar"))
    .screenshot({ path: join(DIR, "ip-tab-title--1280x800--dark.png") });
});
