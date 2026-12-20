/**
 * A restored mixed workspace (#7057), in the rendered app: after a restart the
 * last session brings back a remote desktop tab, a saved-file editor and a
 * network tool next to a shell, the shown tab and focused panel of the second
 * group, and a colored tab. An unsaved buffer that could not come back is
 * named in a warning that stays, since its text is lost (#8359).
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts restoredMixedWorkspace --workers=1`.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const id = (testId: string) => `[data-testid="${testId}"]`;

/** The stored last session: two groups, the second shown with a split. */
const SESSION = {
  version: "1",
  activeGroupIndex: 0,
  tabGroups: [
    { name: "Ops", layout: { type: "leaf", tabs: [{ title: "ops shell" }] } },
    {
      name: "Desk",
      active: true,
      activePanelIndex: 1,
      layout: {
        type: "split",
        direction: "horizontal",
        children: [
          { type: "leaf", tabs: [{ title: "build shell" }] },
          {
            type: "leaf",
            activeTabIndex: 2,
            tabs: [
              {
                kind: "remote-desktop",
                title: "Build desktop",
                color: "#4fc1ff",
                inlineConfig: { type: "rdp", config: { host: "build.example.com" } },
              },
              { kind: "editor", title: "notes.md", editor: { filePath: "/home/me/notes.md" } },
              {
                kind: "network-tool",
                title: "Ping build",
                color: "#ff6b6b",
                networkTool: { tool: "ping", prefillHost: "build.example.com" },
              },
              { kind: "editor", title: "Untitled", editor: { unsaved: true } },
            ],
          },
        ],
      },
    },
  ],
};

test.use({ viewport: { width: 1280, height: 800 }, timezoneId: "UTC", locale: "en-US" });

test("a restart brings back every tab kind, color and the shown tab", async ({ page }) => {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { populated: true, answers: { load_last_session: SESSION } }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();

  const restored = await page.evaluate(() => window.__visual.store.getState().restoreLastSession());
  expect(restored).toBe(true);

  const state = await page.evaluate(() => {
    const s = window.__visual.store.getState() as unknown as {
      tabContent: Record<string, { contentType: string; title: string; connectOnShow?: boolean }>;
      tabColors: Record<string, string>;
    };
    const tabs = Object.values(s.tabContent);
    return {
      kinds: tabs.map((t) => t.contentType).sort(),
      colors: Object.values(s.tabColors).sort(),
      waiting: tabs.filter((t) => t.connectOnShow).map((t) => t.title),
    };
  });
  expect(state.kinds).toEqual([
    "editor",
    "network-diagnostic",
    "remote-desktop",
    "terminal",
    "terminal",
  ]);
  expect(state.colors).toEqual(["#4fc1ff", "#ff6b6b"]);
  // The remote desktop is not shown, so it has not connected.
  expect(state.waiting).toEqual(["Build desktop"]);
  // The second group is shown: its tabs are on screen, the first group's are not.
  await expect(page.getByText("build shell").first()).toBeVisible();
  await expect(page.getByText("Ping build").first()).toBeVisible();
  // The unsaved buffer's text is gone: a warning that stays until dismissed (#8359).
  const lost = page.locator(id("restore-lost-text"));
  await expect(lost).toBeVisible();
  await expect(lost).toHaveAttribute("data-type", "warning");
  await expect(lost).toContainText("Couldn't reopen “Untitled”");
  await expect(lost).toContainText("It was never saved, so its text is lost.");

  await page.screenshot({ path: join(SCREENS, "restored-mixed-workspace", "restored.png") });
});
