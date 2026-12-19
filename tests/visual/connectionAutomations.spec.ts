/**
 * #7159: a connection shows which automations run on it. Deleting one names
 * the automations and schedules that stop; its row tooltip and its editor say
 * "When it connects: runs …"; and a terminal tab's menu offers Run automation…,
 * which opens the run picker on that terminal. Each at the default and the
 * minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts connectionAutomations --workers=1`.
 * The shots land in `test-results/screens/connection-automations/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test } from "@playwright/test";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  store,
} from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

const STAMP = "2026-12-01T08:00:00Z";
const BUILD_BOX = "Work/CI runner";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';

const STATES = {
  "row-tooltip":
    "Hover a connection's name: does its tooltip start with the name, then say its type and what runs when it connects (#8229)?",
  "delete-confirm":
    "Delete a connection an automation and a schedule run on: does the confirm say they stop?",
  editor: "Open the connection's editor: does it say what runs when it connects, and link to it?",
  "tab-menu": "Right-click a terminal tab: can you run an automation into that terminal?",
  "run-picker": "Run automation… from the tab's menu: is the picker aimed at that terminal?",
} as const;

const CAPTURES = new CaptureSet("connection-automations", STATES);

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  extraConnections: [
    {
      id: BUILD_BOX,
      name: "CI runner",
      folderId: "Work",
      config: { type: "local", config: { shell: "zsh" } },
    },
  ],
  automationData: {
    automations: [
      {
        id: "a-cleanup",
        name: "Nightly cleanup",
        tags: [],
        steps: [{ kind: "send-command", command: "./cleanup.sh" }],
        triggers: [{ kind: "on-connect", connectionIds: [BUILD_BOX] }],
        createdAt: STAMP,
        updatedAt: STAMP,
      },
      {
        id: "a-status",
        name: "Show the build status",
        tags: [],
        steps: [{ kind: "send-command", command: "make status" }],
        triggers: [],
        createdAt: STAMP,
        updatedAt: STAMP,
      },
    ],
    schedules: {
      paused: false,
      schedules: [
        {
          id: "s-archive",
          name: "Copy to the archive",
          running: false,
          action: { kind: "automation", automationId: "a-cleanup" },
          targets: { kind: "connections", connectionIds: [BUILD_BOX] },
          rule: { kind: "daily", time: "02:00" },
          missedRuns: "skip",
          enabled: true,
          createdAt: STAMP,
          updatedAt: STAMP,
        },
      ],
    },
  },
};

test.beforeAll(() => CAPTURES.writeIndex());

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`connection automations at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("the delete confirm, the row tooltip and the editor", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        const row = page.locator(id(`connection-item-${BUILD_BOX}`));
        await row.waitFor();
        // #8147: the row's tooltip is the shared styled one on its name, and
        // the row's accessible description; never a native title. #8229: the
        // one row recipe, its type and what runs on connect, no how-to line.
        const tip = "Local · Zsh\nWhen it connects: runs “Nightly cleanup”";
        await expect(row).toHaveAttribute("aria-description", tip);
        await expect(row).not.toHaveAttribute("title");
        const name = row.locator(".connection-tree__label");
        const box = (await name.boundingBox())!;
        // The first pointer contact arms the tooltip; it opens on the next move.
        await page.mouse.move(box.x + 4, box.y + box.height / 2);
        await page.mouse.move(box.x + 8, box.y + box.height / 2);
        const tooltip = page.getByRole("tooltip");
        await expect(tooltip).toContainText("When it connects: runs “Nightly cleanup”");
        await expect(tooltip).toContainText(/^CI runner/);
        // #8234: it opens past the row that holds the star, Start and "…",
        // never on them, at every window size.
        const wrapper = row.locator("xpath=..");
        const rowBox = (await wrapper.boundingBox())!;
        const tipBox = (await tooltip.boundingBox())!;
        expect(tipBox.x).toBeGreaterThanOrEqual(rowBox.x + rowBox.width);
        const actions = wrapper.locator(":scope > button, :scope > span button");
        for (const action of await actions.all()) {
          const a = (await action.boundingBox())!;
          const overlaps =
            a.x < tipBox.x + tipBox.width &&
            tipBox.x < a.x + a.width &&
            a.y < tipBox.y + tipBox.height &&
            tipBox.y < a.y + a.height;
          expect(overlaps, `the tooltip covers ${await action.getAttribute("aria-label")}`).toBe(
            false
          );
        }
        await CAPTURES.shoot(page, "row-tooltip", win, theme, "[data-testid=sidebar]");
        // The pointer moving on to a row action closes the name's tooltip.
        const start = page.locator(id(`persistent-start-${BUILD_BOX}`));
        const startBox = (await start.boundingBox())!;
        await page.mouse.move(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2, {
          steps: 4,
        });
        await expect(page.getByRole("tooltip").filter({ hasText: "Nightly cleanup" })).toHaveCount(
          0
        );
        await restPointer(page);

        await row.click({ button: "right" });
        await page.locator(id("context-connection-delete")).click();
        const dialog = page.locator(id("confirm-delete-dialog"));
        await expect(dialog).toContainText(
          "The automation “Nightly cleanup” and the schedule “Copy to the archive” run on it, and will stop doing so."
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "delete-confirm", win, theme, id("confirm-delete-dialog"));
        await page.locator(id("confirm-delete-cancel")).click();
        await expect(dialog).toHaveCount(0);

        await store(page, "openConnectionEditorTab", BUILD_BOX);
        const line = page.locator(`${EDITOR} ${id("connection-editor-connect-automations")}`);
        await expect(line).toHaveText("When it connects: runs “Nightly cleanup”");
        await CAPTURES.shoot(page, "editor", win, theme, EDITOR);
      });

      test("Run automation… in a terminal tab's menu", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        const tabs = await page.evaluate(() => {
          const state = window.__visual.store.getState();
          const local = { type: "local", config: {} };
          const api = state.addTab("api", "local", local, { contentType: "terminal" }) as string;
          const build = state.addTab("build", "local", local, {
            contentType: "terminal",
          }) as string;
          return { api, build };
        });
        await page.locator(id(`tab-${tabs.api}`)).click({ button: "right" });
        const item = page.locator(id("tab-context-run-automation"));
        await expect(item).toHaveText("Run automation…");
        await CAPTURES.shoot(page, "tab-menu", win, theme, "[role=menu]");

        await item.click();
        await expect(page.locator(id("run-targets-target-active"))).toHaveAttribute(
          "aria-checked",
          "true"
        );
        await expect(page.locator(id(`tab-${tabs.api}`))).toHaveAttribute("aria-selected", "true");
        await restPointer(page);
        await CAPTURES.shoot(page, "run-picker", win, theme, "[role=dialog]");
      });
    });
  }
}
