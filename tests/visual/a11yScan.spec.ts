/**
 * App-level accessibility scan (#10275): axe-core on the composed app in
 * Chromium, where the per-component jest-axe tests (jsdom, one component at a
 * time) cannot look. It finds ARIA structure that breaks only when components
 * are combined (a button inside a roving tree), ids that clash across the
 * sidebar, a tab panel and a dialog, and the rules jsdom skips because it has
 * no layout: `color-contrast` on the rendered theme colours and `target-size`
 * (WCAG 2.2 AA 2.5.8).
 *
 * The states: the main window with saved connections, a remote agent with a
 * reason line and Services in folders (dark, light and high-contrast dark); a
 * second tab group holding a split with three tabs, one pinned and one with
 * unsaved changes, and the unsaved-changes dialog its close X opens; the command palette, root and a
 * sub-picker; every Settings page; the editor of a new SSH connection with a
 * validation error, and its unsaved-changes dialog; the delete confirmation of
 * a connection. Each in dark and light, at 1280x800. The tab and chip close
 * glyphs are pointer-only and hidden from assistive tech, so axe does not
 * measure them; targetSize.spec.ts does (#10289).
 *
 * Known failures are listed in a11yScanBaseline.json, one entry per rule and
 * element, each with the issue that tracks it. A violation that is not listed
 * fails the test, which prints the entry to add. Fix the cause instead when you
 * can; list it only with an issue filed for it. When a fix lands, delete its
 * entries. See docs/testing.md → "Accessibility scans".
 */

import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";

import { expect, test, type Page } from "./visualTest";

import { boot, id, settle, showSidebar, store } from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

/** The WCAG levels the scan holds the app to. */
const TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

/** One known violation: an axe rule on one element, and the issue that tracks it. */
interface BaselineEntry {
  rule: string;
  /** The element, as {@link stableTarget} writes it. */
  target: string;
  /** The tracking issue, as "#1234". */
  issue: string;
  note?: string;
}

const BASELINE: BaselineEntry[] = JSON.parse(
  readFileSync(join(import.meta.dirname, "a11yScanBaseline.json"), "utf8")
);
const KNOWN = new Set(BASELINE.map((e) => `${e.rule} ${e.target}`));

test("every baseline entry names the issue that tracks it, once", () => {
  for (const entry of BASELINE) expect(entry.issue, JSON.stringify(entry)).toMatch(/^#\d+$/);
  expect(KNOWN.size, "duplicate baseline entries").toBe(BASELINE.length);
});

/** Take out the parts of an id that change from run to run: uuids, ULIDs, React ids. */
function withoutRunIds(text: string): string {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\b[0-9A-HJKMNP-TV-Z]{26}\b/g, "<ulid>")
    .replace(/#(?:radix-)?\\3a r[0-9a-z]+\\3a\s?/gi, "#<react-id>")
    .replace(/(?:radix-)?:r[0-9a-z]+:/gi, "<react-id>");
}

/**
 * The element an axe finding is on, in words that name the same element in
 * every run: its `data-testid` when it has one (`testId`, read from the page;
 * axe's HTML snippet cuts long attributes short), otherwise axe's selector,
 * with the run's generated ids (tabs, panels, React's `:r1:`) taken out.
 */
function stableTarget(selector: string, testId: string | null): string {
  return withoutRunIds(testId ? `[data-testid="${testId}"]` : selector);
}

/** Saved connections in a folder, a remote agent whose connect failed, Services in folders. */
const MAIN: VisualScenario = {
  populated: true,
  agentErrors: { "agent-down": "[thub-code:timeout] Connection timed out after 10s" },
  serviceData: {
    tunnels: {
      tunnels: [
        {
          id: "db",
          name: "Shop database",
          sshConnectionId: "Work/Build Box",
          tunnelType: {
            type: "local",
            config: {
              localHost: "127.0.0.1",
              localPort: 15432,
              remoteHost: "db",
              remotePort: 5432,
            },
          },
          autoStart: false,
          reconnectOnDisconnect: false,
          folderId: "shop",
        },
      ],
      states: {
        db: {
          tunnelId: "db",
          status: "connected",
          stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
        },
      },
      folders: [{ id: "shop", name: "Shop", parentId: null, isExpanded: true }],
      userOrder: true,
    },
    services: {
      servers: [
        {
          id: "web",
          name: "Release builds",
          serverType: "http",
          rootDirectory: "/srv/share",
          bindHost: "127.0.0.1",
          port: 8080,
          autoStart: false,
          readOnly: true,
          folderId: "team",
        },
      ],
      states: {
        web: {
          serverId: "web",
          status: "running",
          stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
        },
      },
      folders: [{ id: "team", name: "Team shares", parentId: null, isExpanded: true }],
      userOrder: true,
    },
  },
};

/** The same machine with the built-in connection types, for the editor. */
const EDITOR_SCENARIO: VisualScenario = { ...MAIN, builtinTypes: true };

/** One axe run's results (axe-core itself is not a direct dependency). */
type AxeResults = Awaited<ReturnType<AxeBuilder["analyze"]>>;

const EDITOR = '.connection-editor:not([style*="display: none"])';

/**
 * With `A11Y_SCAN_REPORT=<file>`, every violation, listed or not, is appended
 * to that file as one JSON line with its HTML and axe's summary: the input
 * for filing issues and updating the baseline. Run with `--workers=1`.
 */
const REPORT = process.env.A11Y_SCAN_REPORT;

interface Finding {
  rule: string;
  target: string;
  impact: string;
  summary: string;
}

/** The violations of one axe run that the baseline does not list. */
async function unlisted(page: Page, results: AxeResults, state: string): Promise<Finding[]> {
  const nodes = results.violations.flatMap((violation) =>
    violation.nodes.map((node) => ({
      rule: violation.id,
      node,
      selector: node.target.map(String).join(" >>> "),
    }))
  );
  const testIds = await page.evaluate(
    (selectors) =>
      selectors.map((sel) => {
        try {
          return document.querySelector(sel)?.getAttribute("data-testid") ?? null;
        } catch {
          return null;
        }
      }),
    nodes.map((n) => n.selector)
  );
  const found: Finding[] = [];
  nodes.forEach(({ rule, node, selector }, i) => {
    const target = stableTarget(selector, testIds[i]);
    if (REPORT) {
      const line = { state, rule, target, html: node.html, why: node.failureSummary };
      appendFileSync(REPORT, `${JSON.stringify(line)}\n`);
    }
    if (KNOWN.has(`${rule} ${target}`)) return;
    found.push({
      rule,
      target,
      impact: node.impact ?? "",
      summary: `${state}: ${node.failureSummary?.split("\n").slice(0, 2).join(" ") ?? ""}`,
    });
  });
  return found;
}

/**
 * Scan the page as it is now and return the violations the baseline does not
 * list. `state` only names the findings in the failure message. With `modal`
 * (a dialog's selector), colour contrast is checked inside the dialog only:
 * the window behind it is dimmed by the backdrop and inert, so its text is
 * not meant to be read then. Every other rule still scans the whole window.
 */
async function scan(page: Page, state: string, modal?: string): Promise<Finding[]> {
  await settle(page);
  if (!modal) return unlisted(page, await new AxeBuilder({ page }).withTags(TAGS).analyze(), state);
  const whole = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(["color-contrast"])
    .analyze();
  const dialog = await new AxeBuilder({ page })
    .include(modal)
    .withRules(["color-contrast"])
    .analyze();
  return [...(await unlisted(page, whole, state)), ...(await unlisted(page, dialog, state))];
}

/** Fail softly on new violations, with the baseline entries to add if they are known. */
function expectNone(findings: Finding[], state: string): void {
  const entries = findings.map((f) => ({ rule: f.rule, target: f.target, issue: "#?" }));
  expect
    .soft(
      findings,
      `${state}: new axe violations. Fix them, or file an issue and add to ` +
        `tests/visual/a11yScanBaseline.json:\n${JSON.stringify(entries, null, 2)}`
    )
    .toEqual([]);
}

async function check(page: Page, state: string, modal?: string): Promise<void> {
  expectNone(await scan(page, state, modal), state);
}

/** The main window on Connections, with the failed agent's reason line shown. */
async function bootMain(page: Page, theme: string, scenario = MAIN): Promise<void> {
  await boot(page, scenario, theme);
  await showSidebar(page, "connections");
  await page.locator(id("agent-reason-agent-down")).waitFor();
}

test.use({ viewport: { width: 1280, height: 800 }, timezoneId: "UTC", locale: "en-US" });

test("main window in high-contrast dark", async ({ page }) => {
  await bootMain(page, "high-contrast-dark");
  await check(page, "main--high-contrast-dark");
});

for (const theme of ["dark", "light"] as const) {
  test.describe(`axe scan, ${theme}`, () => {
    test("main window: connections, agents, services", async ({ page }) => {
      await bootMain(page, theme);
      await check(page, `main-connections--${theme}`);
      await showSidebar(page, "services");
      await page.getByText("Team shares").first().waitFor();
      await check(page, `main-services--${theme}`);
    });

    test("split with a pinned and an unsaved tab, and its unsaved-changes dialog", async ({
      page,
    }) => {
      await bootMain(page, theme);
      const dirty = (await page.evaluate(() => {
        const s = () => window.__visual.store.getState();
        const local = { type: "local", config: {} };
        const add = (title: string) =>
          s().addTab(title, "local", local, { contentType: "terminal" }) as string;
        add("api");
        s().addTabGroup("Lab");
        const build = add("build");
        s().setTabPinned(build, true);
        const notes = add("notes");
        s().setEditorDirty(notes, true);
        s().splitPanel("horizontal");
        add("logs");
        return notes;
      })) as string;
      await page.locator(id(`tab-unsaved-${dirty}`)).waitFor();
      await check(page, `split--${theme}`);
      await page.locator(id(`tab-${dirty}`)).hover();
      await page.locator(id(`tab-close-${dirty}`)).click();
      await page.locator(id("unsaved-editor-close-dialog")).waitFor();
      await check(page, `unsaved-tab-close--${theme}`, id("unsaved-editor-close-dialog"));
    });

    test("command palette: root and a sub-picker", async ({ page }) => {
      await bootMain(page, theme);
      await store(page, "setCommandPaletteOpen", true);
      await page.locator(id("command-palette-input")).waitFor();
      await check(page, `palette--${theme}`, id("command-palette"));
      await page.locator(id("command-palette-input")).fill("release builds");
      await page.locator(id("command-palette-item-command:stop-service-web")).waitFor();
      await page.keyboard.press("Alt+Enter");
      await page.locator(id("command-palette-picker")).waitFor();
      await check(page, `palette-picker--${theme}`, id("command-palette"));
    });

    test("every Settings page", async ({ page }) => {
      await bootMain(page, theme);
      await page.evaluate(async () => {
        const state = window.__visual.store.getState() as unknown as {
          loadSchedules(): Promise<void>;
          openSettingsTab(target: { category: string }): void;
        };
        await state.loadSchedules();
        state.openSettingsTab({ category: "general" });
      });
      await page.locator(id("settings-panel")).waitFor();
      const toggle = page.locator(id("settings-navgroup-advanced-toggle"));
      if (await toggle.isVisible()) await toggle.click();
      const categories = await page
        .locator('[data-testid^="settings-nav-"][role=tab]')
        .evaluateAll((tabs) =>
          tabs.map((t) => t.getAttribute("data-testid")!.replace("settings-nav-", ""))
        );
      expect(categories.length).toBeGreaterThan(5);
      for (const category of categories) {
        await page.locator(id(`settings-nav-${category}`)).click();
        await expect(page.locator(id(`settings-nav-${category}`))).toHaveAttribute(
          "aria-selected",
          "true"
        );
        await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
        await check(page, `settings-${category}--${theme}`);
      }
    });

    test("new SSH connection with a validation error, and its unsaved-changes dialog", async ({
      page,
    }) => {
      await bootMain(page, theme, EDITOR_SCENARIO);
      await store(page, "openConnectionEditorTab", "new");
      const editor = page.locator(EDITOR);
      await editor.locator(id("connection-editor-type-select")).click();
      await page.getByRole("option", { name: /^SSH/ }).click();
      const host = editor.locator(id("field-host"));
      await host.fill("x");
      await host.fill("");
      await host.blur();
      await expect(editor.locator(id("field-host-error"))).toBeVisible();
      await check(page, `ssh-editor-error--${theme}`);
      await editor.locator(id("connection-editor-cancel")).click();
      await page.locator(id("unsaved-changes-dialog")).waitFor();
      await check(page, `ssh-editor-unsaved--${theme}`, id("unsaved-changes-dialog"));
    });

    test("delete confirmation of a connection", async ({ page }) => {
      await bootMain(page, theme);
      const row = page.locator('[data-testid^="connection-item-"]').first();
      await row.click({ button: "right" });
      await page.locator(id("context-connection-delete")).click();
      await page.locator(id("confirm-delete-dialog")).waitFor();
      await check(page, `delete-confirm--${theme}`, id("confirm-delete-dialog"));
    });
  });
}
