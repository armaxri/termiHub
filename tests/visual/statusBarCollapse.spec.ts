/**
 * #6390: the status bar collapses instead of pushing items off. With every
 * item active (an SSH tab, a live monitor with a long host and every metric,
 * schedules, services, a connected agent) at the app's minimum window and the
 * default window, every status item is either fully inside the bar or listed
 * in the "+N" overflow popover; no item's box crosses the bar's edge; and a cut
 * host shows an end ellipsis, its full name on hover. The same busy bar with a
 * file editor's items (#8718) is graded at 800 and 1280 px: nothing cut, the
 * editor items leaving in the order of their ranks. Screenshots and
 * `index.json` land in screens/status-bar/ for review.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { BUSY_HOST, BUSY_SESSION_ID } from "./harness/interactionIds";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "status-bar");
const WINDOWS = [
  // Narrower than the app's minimum window: it forces the "+N" stage, so the
  // popover is graded too.
  { width: 560, height: 500 },
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];

/** Every item the busy scenario activates, by test id. */
const ITEMS = [
  "status-bar-ssh",
  "monitoring-host",
  "monitoring-cpu",
  "monitoring-mem",
  "monitoring-disk",
  "monitoring-swap",
  "monitoring-net",
  "schedule-status",
  "services-indicator",
  "agent-updates-indicator",
  "plugins-indicator",
  "persistent-sessions-indicator",
];

const STATES = {
  bar: "Every status item active: what shows in the bar, and is anything cut or pushed off?",
  overflow: "The +N popover open: the items the bar had no room for, each with its label.",
  "overflow-tooltip":
    "A popover row hovered: its tooltip opens beside the popover, not on the rows around it.",
  "bar-with-editor":
    "The busy bar plus a file editor's items (#8718): is anything cut, and do the editor items leave in rank order?",
  "bar-agent-failed":
    "The busy bar with 3 agents connected and 1 failed (#9915): does the shrunk agents chip read 1 beside its red mark, never 3?",
} as const;

/** The window the failed-agent bar is graded at (#9915): where the agents chip shrinks. */
const AGENT_FAILED_WINDOWS = [{ width: 800, height: 600 }];

/** The busy bar's agents (#9915): 3 connected and 1 whose connection failed. */
const AGENTS_ONE_FAILED = {
  agents: [
    ...["lab", "edge", "rack"].map((id) => ({
      id: `agent-${id}`,
      name: `Agent ${id}`,
      config: { host: `${id}.example.com`, port: 22, username: "ops", authMethod: "password" },
      agentSettings: {},
      isExpanded: false,
      connectionState: "connected",
    })),
    {
      id: "agent-down",
      name: "Build server behind the VPN",
      config: { host: "down.example.com", port: 22, username: "ops", authMethod: "password" },
      agentSettings: {},
      isExpanded: false,
      connectionState: "disconnected",
      lastError: "[thub-code:unreachable] connect timed out",
    },
  ],
  sessions: {},
  definitions: {},
  folders: {},
};

/** The windows the busy bar plus editor is graded at (#8718). */
const EDITOR_WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];

/**
 * The file editor's items (#8718), highest rank first: the order they stay in
 * the bar as it runs out of room (StatusBarSlot `priority` in
 * EditorStatusItems).
 */
const EDITOR_ITEMS = [
  "status-bar-position",
  "status-bar-language",
  "status-bar-tab-size",
  "status-bar-eol",
  "status-bar-encoding",
];

/** An editor's status as FileEditor pushes it, with a long language name. */
const EDITOR_STATUS = {
  line: 1204,
  column: 37,
  language: "shell",
  availableLanguages: [
    { id: "plaintext", name: "Plain Text" },
    { id: "shell", name: "Shell Script" },
  ],
  eol: "CRLF",
  tabSize: 4,
  insertSpaces: true,
  encoding: "UTF-8 with BOM",
  encodingEditable: true,
  mixedEol: false,
  fileName: "deploy.sh",
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, extra: Partial<VisualScenario> = {}): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((more) => {
    window.__VISUAL_SCENARIO__ = { populated: true, statusBarBusy: true, ...more };
  }, extra);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  // Under about 570 px the sidebar is a closed drawer (#8770), so wait for the
  // status bar this spec grades, not the sidebar.
  await page.locator("[data-testid=status-bar]").waitFor();
  await page.evaluate(
    ({ host, sessionId }) => {
      const [user, name] = host.split("@");
      window.__visual.store.getState().addTab(
        host,
        "ssh",
        {
          type: "ssh",
          config: { host: name, port: 22, username: user, authMethod: "password" },
        },
        { contentType: "terminal", sessionId }
      );
    },
    { host: BUSY_HOST, sessionId: BUSY_SESSION_ID }
  );
  // Installed plugins and a background session: the store holds them, so
  // they are seeded there.
  await page.evaluate(() => {
    const store = window.__visual.store as unknown as {
      setState(partial: Record<string, unknown>): void;
    };
    const plugin = (id: string, state: string) => ({
      manifest: {
        id,
        name: id,
        version: "1.0.0",
        author: "",
        description: "",
        license: "MIT",
        apiVersion: "1.0",
        platforms: ["macos"],
        permissions: [],
        extensions: {},
      },
      state,
      installedAt: 0,
    });
    store.setState({
      plugins: [plugin("visual-a", "active"), plugin("visual-b", "disabled")],
      persistentSessions: {
        "conn-bg": {
          connectionId: "conn-bg",
          sessionId: "bg-1",
          state: "running",
          attachedTabIds: [],
        },
      },
    });
  });
  // Every item is somewhere: in the bar, or behind the overflow button.
  await page.locator("[data-testid=monitoring-net]").first().waitFor({ state: "attached" });
  await page.locator("[data-testid=agent-updates-indicator]").first().waitFor({
    state: "attached",
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
  await settle(page);
}

interface BarItem {
  testId: string;
  shown: boolean;
  left: number;
  right: number;
}

/** Where each item is: shown in the bar (with its box), or not shown there. */
async function measureBar(page: Page) {
  return page.evaluate((ids) => {
    const bar = document.querySelector<HTMLElement>("[data-testid=status-bar]")!;
    const box = bar.getBoundingClientRect();
    const items: BarItem[] = ids.map((testId) => {
      const el = Array.from(bar.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)).find(
        (e) => e.checkVisibility({ visibilityProperty: true })
      );
      if (!el) return { testId, shown: false, left: 0, right: 0 };
      const r = el.getBoundingClientRect();
      return { testId, shown: true, left: r.left, right: r.right };
    });
    // Every visible item in the bar, also the ones this spec does not name.
    const crossing = Array.from(bar.querySelectorAll<HTMLElement>(".status-bar__item"))
      .filter((el) => el.checkVisibility({ visibilityProperty: true }))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.left < box.left - 0.5 || r.right > box.right + 0.5);
      })
      .map((el) => el.dataset.testid ?? el.textContent?.trim().slice(0, 30) ?? "?");
    return { left: box.left, right: box.right, items, crossing };
  }, ITEMS);
}

/**
 * The host's visible text (#6390): when cut, an element inside draws an
 * ellipsis (a flex box never does) and the end of the name stays visible, as in
 * tabs; the user@ is left to the SSH chip; the full host is in the tooltip.
 */
async function hostCut(page: Page) {
  return page.evaluate((host) => {
    const button = document.querySelector<HTMLElement>(
      "[data-testid=status-bar] [data-testid=monitoring-host]"
    );
    if (!button || !button.checkVisibility({ visibilityProperty: true })) return null;
    // Merged into the SSH chip (#6415): its name is for screen readers only.
    const name = button.querySelector<HTMLElement>(".status-bar__label");
    if (name && getComputedStyle(name).position === "absolute") return null;
    if (button.closest("[data-testid=status-bar-overflow-panel]")) return null;
    const parts = Array.from(button.querySelectorAll<HTMLElement>("*"));
    const cutter = parts.find(
      (el) =>
        getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1
    );
    const style = cutter ? getComputedStyle(cutter) : null;
    const names = [
      button.getAttribute("data-tooltip"),
      button.getAttribute("aria-label"),
      ...parts.map((e) => e.getAttribute("data-tooltip")),
    ];
    const text = (button.innerText ?? "").trim();
    return {
      cut: !!cutter,
      ellipsis: !!style && !style.display.includes("flex"),
      // A part that is never clipped holds the end of the name.
      endShown: parts.some((el) => {
        const t = el.textContent ?? "";
        return (
          el.children.length === 0 &&
          t.length >= 6 &&
          host.endsWith(t) &&
          el.scrollWidth <= el.clientWidth + 1 &&
          getComputedStyle(el).textOverflow !== "ellipsis"
        );
      }),
      userShown: text.includes("@"),
      named: names.some((n) => !!n && n.includes(host)),
    };
  }, BUSY_HOST);
}

/** How much of an item shows: 0 in the popover, 1 shortened, 2 whole. */
async function levels(page: Page): Promise<Record<string, number>> {
  return page.evaluate((ids) => {
    const bar = document.querySelector<HTMLElement>("[data-testid=status-bar]")!;
    const out: Record<string, number> = {};
    for (const testId of ids) {
      const el = bar.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      if (!el) continue;
      if (el.closest("[data-testid=status-bar-overflow-panel]")) out[testId] = 0;
      else if (el.closest(".status-bar__slot--compact")) out[testId] = 1;
      else out[testId] = 2;
    }
    return out;
  }, ITEMS);
}

/**
 * Whether an item shows readable text in the bar: a label at least `min` px
 * wide that is not visually hidden. `null` when the item is not in the bar.
 */
async function textShown(page: Page, testId: string, min = 48): Promise<boolean | null> {
  return page.evaluate(
    ({ testId, min }) => {
      const el = document.querySelector<HTMLElement>(
        `[data-testid=status-bar] [data-testid="${testId}"]`
      );
      if (!el || el.closest("[data-testid=status-bar-overflow-panel]")) return null;
      const label = el.querySelector<HTMLElement>(".status-bar__label") ?? el;
      const r = label.getBoundingClientRect();
      return label.checkVisibility({ visibilityProperty: true }) && r.width >= min;
    },
    { testId, min }
  );
}

/**
 * #6415: what the SSH chip and the host chip show of the host. Both cut it at
 * the same label boundary (the whole registrable domain stays); a tail never
 * starts with a space or a dot.
 */
async function hostTails(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>("[data-testid=status-bar]")!;
    const panel = "[data-testid=status-bar-overflow-panel]";
    return ["status-bar-ssh", "monitoring-host"].map((testId) => {
      const el = bar.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      if (!el || el.closest(panel)) {
        return { testId, shown: false, labelShown: false, tail: null, headWidth: null };
      }
      const tail = el.querySelector<HTMLElement>(".ui-truncate__tail");
      const head = el.querySelector<HTMLElement>(".ui-truncate__head");
      const label = el.querySelector<HTMLElement>(".status-bar__label");
      // A label moved off screen for screen readers only is not seen.
      const labelShown =
        !!label &&
        label.getBoundingClientRect().width > 2 &&
        getComputedStyle(label).position !== "absolute";
      return {
        testId,
        shown: true,
        labelShown,
        tail: tail?.textContent ?? null,
        // innerText ignores the drawn "…": the head's box says how much shows.
        headWidth: head ? head.getBoundingClientRect().width : null,
      };
    });
  });
}

/** #6415: the icon-only items in the bar, with the words a tooltip and a screen reader get. */
async function iconOnlyNames(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>("[data-testid=status-bar]")!;
    return (
      Array.from(bar.querySelectorAll<HTMLElement>(".status-bar__slot--compact .status-bar__item"))
        .filter((el) => !el.closest("[data-testid=status-bar-overflow-panel]"))
        // Its own slot is in its short form, not only one it is nested in.
        .filter((el) =>
          el.closest(".status-bar__slot")?.classList.contains("status-bar__slot--compact")
        )
        .filter((el) => el.checkVisibility({ visibilityProperty: true }))
        .map((el) => ({
          testId: el.dataset.testid ?? "?",
          // A Radix tooltip names it in aria-describedby only while open; the
          // trigger's aria-label carries the same words.
          aria: el.getAttribute("aria-label") ?? el.textContent ?? "",
          title: el.getAttribute("data-tooltip") ?? el.getAttribute("aria-label") ?? "",
        }))
    );
  });
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: (name === "bar-with-editor"
          ? EDITOR_WINDOWS
          : name === "bar-agent-failed"
            ? AGENT_FAILED_WINDOWS
            : WINDOWS
        ).map((w) => `${name}--${w.width}x${w.height}.png`),
      })),
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`status bar at ${size}`, () => {
    test.use({ viewport });

    test("every item fits in the bar or the overflow popover", async ({ page }) => {
      await boot(page);
      await page.screenshot({ path: join(DIR, `bar--${size}.png`) });

      const bar = await measureBar(page);
      expect(bar.crossing, "status items crossing the bar's edge").toEqual([]);

      const host = await hostCut(page);
      if (host?.cut) {
        expect.soft(host.ellipsis, "the cut host shows an ellipsis").toBe(true);
        expect.soft(host.endShown, "the cut host keeps its end (middle cut)").toBe(true);
      }
      if (host) {
        expect.soft(host.named, "the full host is in the tooltip").toBe(true);
        expect.soft(host.userShown, "the host leaves user@ to the SSH chip").toBe(false);
      }

      // One host cut for both chips (#6415): the same domain end, never a
      // tail starting with a space or a dot.
      const tails = (await hostTails(page)).filter((t) => t.shown && t.tail !== null);
      for (const t of tails) {
        expect.soft(t.tail, `${t.testId} keeps the whole domain`).toMatch(/^example\.com(:22)?$/u);
      }
      // No stray space after a "…" in the bar (#6405, #6415).
      expect.soft(await page.evaluate(middleEllipsisProblems), "gaps after …").toEqual([]);
      // Below 800px no fragment of the head shows (#6415): the SSH chip keeps
      // the domain end.
      if (viewport.width < 800) {
        const [ssh] = await hostTails(page);
        if (ssh.shown && ssh.labelShown) {
          expect.soft(ssh.tail, "SSH shows the domain end").toBe("example.com:22");
          // Its head shows readably, or not at all (the short form's "…").
          const head = ssh.headWidth ?? 0;
          expect.soft(head === 0 || head >= 48, `SSH head is no fragment (${head}px)`).toBe(true);
        }
      }
      // The host shows once (#8717): beside the SSH chip for the same machine
      // the host-stats item is its icon alone at every width, its name in its
      // tooltip and accessible name.
      const [, hostChip] = await hostTails(page);
      if (hostChip.shown) {
        expect.soft(hostChip.labelShown, "the host merges into the SSH chip").toBe(false);
        const hostNames = await page.evaluate(
          (name) =>
            Array.from(
              document.querySelectorAll<HTMLElement>("[data-testid=status-bar] .status-bar__item")
            )
              .filter((el) => !el.closest("[data-testid=status-bar-overflow-panel]"))
              .filter((el) => el.checkVisibility({ visibilityProperty: true }))
              .filter((el) => (el.innerText ?? "").includes(name)).length,
          "example.com"
        );
        expect.soft(hostNames, "the host's name is seen once in the bar").toBe(1);
      }
      // At 800x600 the busy bar keeps CPU, Mem and the notification bell
      // (#8717): lower-ranked items (Swap, Net, neutral counts, the develop
      // badge) leave first.
      if (viewport.width === 800) {
        const kept = await page.evaluate(() =>
          ["monitoring-cpu", "monitoring-mem", "notification-bell"].filter((testId) => {
            const el = document.querySelector<HTMLElement>(
              `[data-testid=status-bar] [data-testid="${testId}"]`
            );
            return (
              !!el &&
              !el.closest("[data-testid=status-bar-overflow-panel]") &&
              el.checkVisibility({ visibilityProperty: true })
            );
          })
        );
        expect(kept, "CPU, Mem and Notifications stay in the bar").toEqual([
          "monitoring-cpu",
          "monitoring-mem",
          "notification-bell",
        ]);
      }
      // Every icon-only item names itself whole, for hover and screen readers.
      for (const item of await iconOnlyNames(page)) {
        expect.soft(item.aria.length, `${item.testId} has an accessible name`).toBeGreaterThan(8);
        expect.soft(item.title.length, `${item.testId} has a tooltip`).toBeGreaterThan(8);
      }
      // The shield after :22 is explained by the chip's tooltip and name.
      const ssh = page.locator("[data-testid=status-bar] [data-testid=status-bar-ssh]");
      if ((await ssh.count()) > 0) {
        await expect.soft(ssh).toHaveAttribute("data-tooltip", /Encrypted \(SSH\), host key/u);
        await expect.soft(ssh).toHaveAttribute("aria-label", /encrypted, host key/u);
        // The chip's tooltip ends with what the shield means (#6421, #8716):
        // the shared tooltip, never a native title nested on the shield.
        const nativeTitles = await ssh.evaluate(
          (chip) =>
            [chip, ...Array.from(chip.querySelectorAll("*"))].filter((el) =>
              el.hasAttribute("title")
            ).length
        );
        expect.soft(nativeTitles, "the SSH chip carries no native title").toBe(0);
      }
      // A metric names the host it measures (#6421): beside an icon-only host
      // chip, "Disk 91%" alone does not say whose disk.
      const metricNames = await page.evaluate(() =>
        ["monitoring-cpu", "monitoring-mem", "monitoring-disk", "monitoring-swap", "monitoring-net"]
          .map((testId) =>
            document.querySelector<HTMLElement>(
              `[data-testid=status-bar] [data-testid="${testId}"]`
            )
          )
          .filter((el): el is HTMLElement => el !== null)
          .map((el) => ({
            testId: el.dataset.testid ?? "?",
            title: el.getAttribute("data-tooltip") ?? "",
            aria: el.getAttribute("aria-label") ?? "",
          }))
      );
      expect(metricNames.length, "the busy scenario shows metrics").toBeGreaterThan(0);
      const onHost = / on build-server-in-the-frankfurt-datacenter\.example\.com\b/u;
      for (const metric of metricNames) {
        expect.soft(metric.title, `${metric.testId} tooltip names the host`).toMatch(onHost);
        expect.soft(metric.aria, `${metric.testId} accessible name names the host`).toMatch(onHost);
      }
      // Which host and session this is outranks the numbers (#6390 review): the
      // SSH target and the host keep readable text while any metric shows.
      const metricShown = bar.items.some(
        (item) =>
          item.shown && item.testId.startsWith("monitoring-") && item.testId !== "monitoring-host"
      );
      if (metricShown) {
        expect.soft(await textShown(page, "status-bar-ssh"), "SSH target readable").toBe(true);
        // The host reads in its own chip, or is merged into the SSH chip
        // beside it, which names the same machine (#6415).
        const [, merged] = await hostTails(page);
        if (merged.labelShown) {
          expect.soft(await textShown(page, "monitoring-host"), "host readable").toBe(true);
        }
      }
      // Swap and Net leave before CPU, Mem and Disk do.
      const shownIds = new Set(bar.items.filter((i) => i.shown).map((i) => i.testId));
      if (["monitoring-cpu", "monitoring-mem", "monitoring-disk"].some((id) => !shownIds.has(id))) {
        expect.soft(shownIds.has("monitoring-swap"), "swap gone before cpu/mem/disk").toBe(false);
        expect.soft(shownIds.has("monitoring-net"), "net gone before cpu/mem/disk").toBe(false);
      }
      // A blocked schedule keeps saying so in the bar: its words, or
      // in its short form a warning-coloured icon and the warning count only
      // (#6421): no "!" beside a number, which read as "1!".
      const scheduleText = await textShown(page, "schedule-status");
      if (scheduleText === false) {
        const seen = await page
          .locator("[data-testid=status-bar] [data-testid=schedule-status]")
          .evaluate((el) => {
            const visible = Array.from(el.querySelectorAll<HTMLElement>("span"))
              .filter((s) => s.children.length === 0)
              .filter((s) => s.checkVisibility({ visibilityProperty: true }))
              .filter((s) => s.getBoundingClientRect().width > 2)
              .map((s) => (s.textContent ?? "").trim())
              .filter(Boolean);
            return { visible, aria: el.getAttribute("aria-label") ?? "" };
          });
        expect.soft(seen.visible, "the short schedule shows only its warning count").toEqual(["1"]);
        expect
          .soft(seen.aria, "the short schedule says what the count means")
          .toMatch(/^1 schedule blocked\b/u);
        const colours = await page
          .locator("[data-testid=status-bar] [data-testid=schedule-status]")
          .evaluate((el) => {
            const icon = el.querySelector("svg")!;
            const plain = document.querySelector("[data-testid=status-bar]")!;
            return [getComputedStyle(icon).color, getComputedStyle(plain).color];
          });
        expect.soft(colours[0], "the warning icon is not the plain colour").not.toBe(colours[1]);
      }

      // Warnings (a blocked schedule, Disk 91%) stay in the bar until
      // the session and host themselves leave it; a warning metric outranks a
      // normal one.
      if (shownIds.has("status-bar-ssh") || shownIds.has("monitoring-host")) {
        for (const id of ["schedule-status", "monitoring-disk"]) {
          expect.soft(shownIds.has(id), `${id} (a warning) stays while SSH/host show`).toBe(true);
        }
      }
      if (["monitoring-cpu", "monitoring-mem"].some((id) => shownIds.has(id))) {
        expect.soft(shownIds.has("monitoring-disk"), "Disk 91% outranks normal metrics").toBe(true);
      }
      // A count shrunk to its icon keeps its number, and neutral counts shrink
      // together.
      const counts = await page.evaluate(() =>
        ["services-indicator", "plugins-indicator", "agent-updates-indicator"].map((testId) => {
          const el = document.querySelector<HTMLElement>(
            `[data-testid=status-bar] [data-testid="${testId}"]`
          );
          if (!el || el.closest("[data-testid=status-bar-overflow-panel]")) return null;
          const compact = !!el.closest(".status-bar__slot--compact");
          // A warning (a failed agent, #7128) keeps its words longer by design.
          const warning = el.hasAttribute("data-status-warning");
          // What is seen: a short form's label is there for screen readers only.
          const seen = el.cloneNode(true) as HTMLElement;
          // Shrunk, a count drawn for its mark replaces the leading one (#9915).
          const unseen = compact
            ? ".status-bar__label, .status-bar__count--full"
            : ".status-bar__count--short";
          seen.querySelectorAll(unseen).forEach((l) => l.remove());
          // Its meaning icon is drawn, before the number (#8756).
          const icon = el.querySelector("svg");
          const number = Array.from(el.querySelectorAll<HTMLElement>(".status-bar__count")).find(
            (n) => n.getBoundingClientRect().width > 2
          );
          const iconFirst =
            !!icon &&
            icon.getBoundingClientRect().width > 0 &&
            (!number ||
              icon.getBoundingClientRect().right <= number.getBoundingClientRect().left + 0.5);
          return {
            testId,
            compact,
            warning,
            iconFirst,
            text: (seen.textContent ?? "").trim(),
          };
        })
      );
      const inBar = counts.filter((c) => c !== null);
      for (const count of inBar) {
        expect.soft(count.text, `${count.testId} shows its number`).toMatch(/\d/);
        // The number never stands alone (#8756): the short form is icon and number.
        expect.soft(count.iconFirst, `${count.testId} shows its icon before the number`).toBe(true);
        // In full, the first count names what it counts (#8756).
        if (!count.compact) {
          expect
            .soft(count.text, `${count.testId} names what it counts`)
            .toMatch(/^\d+ (services?|tunnels?|file servers?|plugins?|agents?)\b/u);
        }
      }
      expect
        .soft(
          new Set(inBar.filter((c) => !c.warning).map((c) => c.compact)).size,
          "neutral counts shrink together"
        )
        .toBeLessThanOrEqual(1);

      const hidden = bar.items.filter((item) => !item.shown).map((item) => item.testId);
      const overflow = page.locator("[data-testid=status-bar-overflow]");
      if (hidden.length === 0) {
        await expect(overflow).toHaveCount(0);
        return;
      }
      // What the bar leaves out is behind "N more", where N counts it.
      await expect(overflow).toBeVisible();
      const slots = await page
        .locator("[data-testid=status-bar-overflow-panel] .status-bar__slot")
        .count();
      await expect(overflow).toHaveText(`${slots} more`);
      // "+N" says when it holds a warning.
      const hidesWarning = await page.evaluate(
        () =>
          document.querySelector(
            "[data-testid=status-bar-overflow-panel] [data-status-warning]"
          ) !== null
      );
      if (hidesWarning) {
        await expect
          .soft(overflow, "+N flags a hidden warning")
          .toHaveAttribute("data-warning", "true");
      }
      await overflow.click();
      const panel = page.locator("[data-testid=status-bar-overflow-panel]");
      await expect(panel).toBeVisible();
      for (const testId of hidden) {
        await expect(panel.locator(`[data-testid="${testId}"]`), testId).toBeVisible();
      }
      // The popover sits inside the window, every item in it whole.
      const inside = await panel.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const items = Array.from(el.querySelectorAll<HTMLElement>(".status-bar__item")).filter(
          (item) => {
            const b = item.getBoundingClientRect();
            return b.width > 0 && (b.left < r.left - 0.5 || b.right > r.right + 0.5);
          }
        );
        return {
          inWindow: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          cut: items.map((item) => item.dataset.testid ?? item.textContent),
        };
      });
      expect(inside.inWindow, "the popover is inside the window").toBe(true);
      // 8px from the bar's edges, its caret over "+N" (#6415).
      const anchor = await page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>(
          "[data-testid=status-bar-overflow-panel]"
        )!;
        const bar = document.querySelector<HTMLElement>("[data-testid=status-bar]")!;
        const button = document.querySelector<HTMLElement>("[data-testid=status-bar-overflow]")!;
        const caret = panel.querySelector<HTMLElement>(".status-bar__overflow-caret");
        const p = panel.getBoundingClientRect();
        const b = button.getBoundingClientRect();
        const box = bar.getBoundingClientRect();
        const c = caret?.getBoundingClientRect();
        return {
          leftMargin: p.left - box.left,
          rightMargin: box.right - p.right,
          caretOff: c ? Math.abs(c.left + c.width / 2 - (b.left + b.width / 2)) : null,
        };
      });
      expect.soft(anchor.leftMargin, "popover 8px from the left").toBeGreaterThanOrEqual(7.5);
      expect.soft(anchor.rightMargin, "popover 8px from the right").toBeGreaterThanOrEqual(7.5);
      expect.soft(anchor.caretOff, "the caret points at +N").not.toBeNull();
      expect.soft(anchor.caretOff ?? 99, "the caret points at +N").toBeLessThanOrEqual(2);
      // The caret is seen (#6421): big enough, not under the bar, and at least
      // 3:1 against the bar it points into (WCAG non-text contrast).
      const caret = await page.evaluate(() => {
        const el = document.querySelector<HTMLElement>(".status-bar__overflow-caret")!;
        const bar = document.querySelector<HTMLElement>("[data-testid=status-bar]")!;
        const button = document.querySelector<HTMLElement>("[data-testid=status-bar-overflow]")!;
        const r = el.getBoundingClientRect();
        // The caret lets clicks through; for the hit test it must not.
        el.style.pointerEvents = "auto";
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 1);
        el.style.pointerEvents = "";
        const rgb = (c: string) => (c.match(/[\d.]+/gu) ?? []).slice(0, 3).map(Number);
        const lum = ([r8, g8, b8]: number[]) => {
          const ch = (v: number) => {
            const x = v / 255;
            return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * ch(r8) + 0.7152 * ch(g8) + 0.0722 * ch(b8);
        };
        // The colour it is painted in: its fill, or its widest opaque border.
        const style = getComputedStyle(el);
        const painted = [
          { width: r.width * r.height, colour: style.backgroundColor },
          ...(["Top", "Right", "Bottom", "Left"] as const).map((side) => ({
            width: parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)),
            colour: style.getPropertyValue(`border-${side.toLowerCase()}-color`),
          })),
        ]
          .filter((p) => p.width > 0 && !/rgba\([^)]*,\s*0\)|transparent/u.test(p.colour))
          .sort((a, b) => b.width - a.width);
        const fg = lum(rgb(painted[0]?.colour ?? style.color));
        const bg = lum(rgb(getComputedStyle(bar).backgroundColor));
        return {
          width: r.width,
          height: r.height,
          onTop: hit === el,
          aboveButton: r.bottom <= button.getBoundingClientRect().top + 0.5,
          contrast: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05),
        };
      });
      expect.soft(caret.width, "the caret is wide enough to see").toBeGreaterThanOrEqual(10);
      expect.soft(caret.height, "the caret is tall enough to see").toBeGreaterThanOrEqual(5);
      expect.soft(caret.onTop, "nothing covers the caret").toBe(true);
      expect.soft(caret.aboveButton, "the caret does not cover +N").toBe(true);
      expect.soft(caret.contrast, "caret contrast against the bar").toBeGreaterThanOrEqual(3);
      // A host's metrics are listed under its name, apart from the other items.
      const metricsHidden = hidden.filter(
        (id) => id.startsWith("monitoring-") && id !== "monitoring-host"
      );
      if (metricsHidden.length > 0) {
        const group = panel.locator("[data-testid=status-bar-overflow-host]");
        await expect.soft(group).toBeVisible();
        await expect
          .soft(group.locator("[data-testid=status-bar-overflow-host-heading]"))
          .toContainText("example.com");
        for (const id of metricsHidden) {
          await expect
            .soft(group.locator(`[data-testid="${id}"]`), `${id} under the host`)
            .toHaveCount(1);
        }
        await expect
          .soft(group.locator("[data-testid=services-indicator]"), "services not under the host")
          .toHaveCount(0);
        // The host's metrics still in the bar are listed too, marked as such
        // (#6421), so the heading names every number of that host.
        const metricsInBar = bar.items
          .filter((i) => i.shown && i.testId.startsWith("monitoring-"))
          .filter((i) => i.testId !== "monitoring-host");
        const mirrors = group.locator("[data-testid=status-bar-overflow-shown]");
        await expect
          .soft(mirrors, "every bar metric under the host")
          .toHaveCount(metricsInBar.length);
        const mirrorTexts = await mirrors.allInnerTexts();
        for (const item of metricsInBar) {
          const text = await page
            .locator(`[data-testid=status-bar] [data-testid="${item.testId}"]`)
            .innerText();
          expect
            .soft(
              mirrorTexts.some((t) => t.includes(text.trim()) && t.includes("(shown in bar)")),
              `${item.testId} listed under the host as "(shown in bar)"`
            )
            .toBe(true);
        }
      }
      // Background sessions, services, plugins and agents are the app's, not
      // the host's (#6421): they sit under an "App" heading, with the branch chip.
      const appIds = [
        "persistent-sessions-indicator",
        "services-indicator",
        "plugins-indicator",
        "agent-updates-indicator",
        "update-indicator",
      ];
      const appHidden = [];
      for (const id of appIds) {
        if ((await panel.locator(`[data-testid="${id}"]`).count()) > 0) appHidden.push(id);
      }
      if (appHidden.length > 0) {
        const app = panel.locator("[data-testid=status-bar-overflow-app-group]");
        await expect.soft(app).toBeVisible();
        await expect
          .soft(app.locator("[data-testid=status-bar-overflow-app-heading]"))
          .toHaveText("App");
        for (const id of appHidden) {
          await expect.soft(app.locator(`[data-testid="${id}"]`), `${id} under App`).toHaveCount(1);
        }
      }
      // One item per row, each with words saying what it is, nothing cut.
      const rows = await panel.evaluate((el) =>
        Array.from(
          el.querySelectorAll<HTMLElement>(".status-bar__overflow-list > .status-bar__slot")
        ).map((slot) => {
          const text = (slot.innerText ?? "").trim();
          const cut = Array.from(slot.querySelectorAll<HTMLElement>("*")).some(
            (e) =>
              getComputedStyle(e).textOverflow === "ellipsis" && e.scrollWidth > e.clientWidth + 1
          );
          return { text, height: slot.getBoundingClientRect().height, cut };
        })
      );
      for (const row of rows) {
        expect.soft(row.text, "a popover row names its item").toMatch(/[A-Za-z]{3,}/);
        expect.soft(row.height, `"${row.text}" stays on one row`).toBeLessThanOrEqual(32);
        expect.soft(row.cut, `"${row.text}" is not cut in the popover`).toBe(false);
      }
      expect(inside.cut, "items cut inside the popover").toEqual([]);
      expect
        .soft(await page.evaluate(middleEllipsisProblems), "gaps after … (popover)")
        .toEqual([]);
      // A row's tooltip opens beside the popover, never on the rows above or
      // below it (#8756): hover an App row and the tooltip clears them all. At
      // 560 px, under the app's minimum window, the popover is as wide as the
      // bar and there is no side left.
      const appRow = panel
        .locator("[data-testid=status-bar-overflow-app-group] .status-bar__item[data-tooltip]")
        .first();
      if (viewport.width >= 800 && (await appRow.count()) > 0) {
        await appRow.hover();
        const tip = page.locator(".ui-tooltip__content").first();
        await expect(tip).toBeVisible();
        const overlap = await page.evaluate(() => {
          const t = document.querySelector<HTMLElement>(".ui-tooltip__content")!;
          const tr = t.getBoundingClientRect();
          const p = document
            .querySelector<HTMLElement>("[data-testid=status-bar-overflow-panel]")!
            .getBoundingClientRect();
          return {
            onPanel: tr.left < p.right - 0.5 && tr.right > p.left + 0.5,
            inWindow: tr.left >= 0 && tr.right <= innerWidth,
          };
        });
        expect.soft(overlap.onPanel, "the row tooltip clears the popover's rows").toBe(false);
        expect.soft(overlap.inWindow, "the row tooltip stays inside the window").toBe(true);
        await settle(page);
        await page.screenshot({ path: join(DIR, `overflow-tooltip--${size}.png`) });
        // Away from the tooltip's side, in two moves: the first leaves the row,
        // the second ends Radix's grace area toward the tooltip.
        await page.mouse.move(viewport.width - 4, 4);
        await page.mouse.move(viewport.width - 4, 12);
        await expect(tip).toBeHidden();
      }
      await settle(page);
      await page.screenshot({ path: join(DIR, `overflow--${size}.png`) });

      // Escape closes it and gives focus back to the button.
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(overflow).toBeFocused();
    });
  });
}

test.describe("status bar as the window widens", () => {
  test.use({ viewport: { width: 560, height: 600 } });

  test("a wider window never shows an item less, and room enough collapses nothing", async ({
    page,
  }) => {
    await boot(page);
    let previous: Record<string, number> = {};
    for (const width of [560, 640, 720, 800, 900, 1024, 1152, 1280, 1440, 1600, 1920, 2200]) {
      await page.setViewportSize({ width, height: 600 });
      await settle(page);
      await settle(page);
      const now = await levels(page);
      for (const [testId, level] of Object.entries(now)) {
        expect
          .soft(level, `${testId} at ${width}px shows less than at a narrower width`)
          .toBeGreaterThanOrEqual(previous[testId] ?? 0);
      }
      previous = now;
    }
    // At 2200 there is room for everything whole.
    expect(Object.values(previous).every((level) => level === 2)).toBe(true);
    await expect(page.locator("[data-testid=status-bar-overflow]")).toHaveCount(0);
  });
});

/**
 * Where each editor item is (#8718): 2 shown in the bar, 0 in the "+N"
 * popover or gone, with whether a shown one's box leaves the bar.
 */
async function editorLevels(page: Page) {
  return page.evaluate((ids) => {
    const bar = document.querySelector<HTMLElement>("[data-testid=status-bar]")!;
    const box = bar.getBoundingClientRect();
    return ids.map((testId) => {
      const el = Array.from(bar.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)).find(
        (e) =>
          e.checkVisibility({ visibilityProperty: true }) &&
          !e.closest("[data-testid=status-bar-overflow-panel]")
      );
      if (!el) return { testId, level: 0, cut: false };
      const r = el.getBoundingClientRect();
      const cut =
        r.left < box.left - 0.5 || r.right > box.right + 0.5 || el.scrollWidth > el.clientWidth + 1;
      return { testId, level: 2, cut };
    });
  }, EDITOR_ITEMS);
}

for (const viewport of EDITOR_WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`busy status bar with an editor at ${size}`, () => {
    test.use({ viewport });

    test("nothing is cut and the editor items leave in rank order", async ({ page }) => {
      await boot(page);
      await page.evaluate((status) => {
        window.__visual.store.getState().setEditorStatus(status as never);
      }, EDITOR_STATUS);
      await page.locator("[data-testid=status-bar-position]").first().waitFor({
        state: "attached",
      });
      await settle(page);
      await settle(page);
      await page.screenshot({ path: join(DIR, `bar-with-editor--${size}.png`) });

      const bar = await measureBar(page);
      expect(bar.crossing, "status items crossing the bar's edge").toEqual([]);

      const editor = await editorLevels(page);
      for (const item of editor.filter((i) => i.level === 2)) {
        expect.soft(item.cut, `${item.testId} is whole in the bar`).toBe(false);
      }
      // A higher-ranked item never leaves before a lower-ranked one.
      for (let i = 1; i < editor.length; i++) {
        expect
          .soft(editor[i - 1].level, `${editor[i - 1].testId} stays while ${editor[i].testId} does`)
          .toBeGreaterThanOrEqual(editor[i].level);
      }
      // What the bar leaves out is in the "+N" popover, whole.
      const hidden = editor.filter((i) => i.level === 0).map((i) => i.testId);
      if (hidden.length === 0) return;
      const overflow = page.locator("[data-testid=status-bar-overflow]");
      await expect(overflow).toBeVisible();
      await overflow.click();
      const panel = page.locator("[data-testid=status-bar-overflow-panel]");
      await expect(panel).toBeVisible();
      for (const testId of hidden) {
        await expect.soft(panel.locator(`[data-testid="${testId}"]`), testId).toBeVisible();
      }
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
    });
  });
}

for (const viewport of AGENT_FAILED_WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`busy status bar with a failed agent at ${size}`, () => {
    test.use({ viewport });

    test("the shrunk agents chip shows the failed count beside its red mark (#9915)", async ({
      page,
    }) => {
      await boot(page, { agentsView: AGENTS_ONE_FAILED });
      const chip = page.locator("[data-testid=status-bar] [data-testid=agent-updates-indicator]");
      await expect(chip).toHaveAttribute("aria-label", /^3 agents connected, 1 failed\b/u);
      await settle(page);
      await page.screenshot({ path: join(DIR, `bar-agent-failed--${size}.png`) });

      const seen = await chip.evaluate((el) => ({
        inPanel: !!el.closest("[data-testid=status-bar-overflow-panel]"),
        compact: !!el.closest(".status-bar__slot--compact"),
        // What is drawn: leaf spans with a box, not the screen-reader-only words.
        visible: Array.from(el.querySelectorAll<HTMLElement>("span"))
          .filter((s) => s.children.length === 0)
          .filter((s) => s.checkVisibility({ visibilityProperty: true }))
          .filter((s) => s.getBoundingClientRect().width > 2)
          .map((s) => (s.textContent ?? "").trim())
          .filter(Boolean),
        red: !!el.querySelector("[data-testid=agent-updates-dot].attention-mark--error"),
      }));
      expect(seen.inPanel, "the agents chip stays in the bar").toBe(false);
      expect(seen.red, "the agents chip carries the red mark").toBe(true);
      // At 800 px the busy bar has no room for its words: it shrinks.
      expect(seen.compact, "the agents chip is in its short form").toBe(true);
      // Shrunk: the 1 failed agent, never the 3 connected beside a red mark.
      expect(seen.visible).toEqual(["1"]);
    });
  });
}
