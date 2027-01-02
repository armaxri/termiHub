/**
 * The first-run start screen's import route and privacy line (#7198), in the
 * rendered app:
 *
 * - Saved PuTTY sessions found on this computer are offered first, and the
 *   "Import from another tool…" link stays beside them.
 * - A found MobaXterm configuration or `~/.ssh/config` hosts are offered on
 *   their own, and all three sources found at once still fit the small
 *   800x600 window with the links and privacy line in view (#10103).
 * - One muted line says termiHub checks GitHub for updates, with Privacy and
 *   Change links.
 * - Settings ▸ Import & migration says onboarding from a file needs a
 *   host-based connection before a file is picked, and offers New connection.
 * - A profile whose saved connections all live on remote agents is no first
 *   run: the empty window lists them, each naming its agent (#9171).
 *
 * Each is screenshotted in every built-in theme for human review.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;

/** A fresh profile on a computer with saved PuTTY sessions. */
const SCENARIO: VisualScenario = { populated: false, puttyImport: true };

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, scenario: VisualScenario = SCENARIO): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await settle(page);
}

/** Screenshot the page in every theme under `first-run-start/<name>-<theme>.png`. */
async function captureThemes(
  page: Page,
  testInfo: TestInfo,
  name: string,
  themes: readonly string[] = THEMES
): Promise<void> {
  for (const theme of themes) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "first-run-start", `${name}-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

test("the start screen offers found PuTTY sessions, keeps the general link and says what is sent", async ({
  page,
}, testInfo) => {
  await boot(page);
  const importRow = page.locator("[data-testid=empty-window-import]");
  await expect(page.locator("[data-testid=empty-window-import-putty]")).toHaveText(
    /^Import \d+ PuTTY sessions?…$/
  );
  // PuTTY leads the found sources; the general link and, beside it, the quiet
  // "Restore from backup…" link come last (#9106).
  await expect(importRow.locator("button").first()).toHaveAttribute(
    "data-testid",
    "empty-window-import-putty"
  );
  await expect(importRow.locator("button").nth(-2)).toHaveAttribute(
    "data-testid",
    "empty-window-import-other"
  );
  await expect(importRow.locator("button").last()).toHaveAttribute(
    "data-testid",
    "empty-window-restore"
  );
  await expect(page.locator("[data-testid=empty-window-restore]")).toHaveClass(/ui-btn--ghost/);
  await expect(page.locator("[data-testid=connections-empty-state]")).toHaveClass(
    /connections-empty--compact/
  );
  await expect(page.locator("[data-testid=empty-window-privacy]")).toContainText(
    "termiHub checks GitHub for updates automatically."
  );
  await expect(page.locator("[data-testid=empty-window-privacy-link]")).toHaveText("Privacy");
  await expect(page.locator("[data-testid=empty-window-privacy-change]")).toHaveText("Change");
  await expect(page.locator("button.ui-btn--primary:visible")).toHaveText(["New connection"]);
  await captureThemes(page, testInfo, "start-screen");

  await page.locator("[data-testid=empty-window-import-putty]").click();
  await expect(page.locator("[data-testid=putty-import-list]")).toBeVisible();
});

/** The themes the found-sources shots (#10103) are taken in. */
const FOUND_THEMES = ["dark", "light"] as const;

// #10103: each other source found on its own is offered on the start screen.
for (const { source, scenario, testid, label } of [
  {
    source: "mobaxterm",
    scenario: { populated: false, mobaxtermImport: true },
    testid: "empty-window-import-mobaxterm",
    label: /^Import from MobaXterm…$/,
  },
  {
    source: "ssh-config",
    scenario: { populated: false, sshConfigImport: true },
    testid: "empty-window-import-ssh-config",
    label: /^Import \d+ hosts? from ~\/\.ssh\/config…$/,
  },
] satisfies {
  source: string;
  scenario: VisualScenario;
  testid: string;
  label: RegExp;
}[]) {
  test(`the start screen offers a found ${source} source on its own`, async ({
    page,
  }, testInfo) => {
    await boot(page, scenario);
    const importRow = page.locator("[data-testid=empty-window-import]");
    await expect(page.locator(`[data-testid=${testid}]`)).toHaveText(label);
    await expect(importRow.locator("button").first()).toHaveAttribute("data-testid", testid);
    await expect(page.locator("[data-testid=empty-window-import-putty]")).toHaveCount(0);
    await expect(page.locator("button.ui-btn--primary:visible")).toHaveText(["New connection"]);
    await captureThemes(page, testInfo, `start-screen-${source}`, FOUND_THEMES);
  });
}

// #10103: PuTTY, MobaXterm and ~/.ssh/config all found; everything must stay
// in view without scrolling. #10104: the found buttons read as one group, all
// in one row or all in one column of equal width, never one alone on a line.
for (const viewport of [
  { width: 1280, height: 800 },
  { width: 800, height: 600 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`the start screen offers every found import source (${size})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await boot(page, {
      populated: false,
      puttyImport: true,
      mobaxtermImport: true,
      sshConfigImport: true,
    });
    const found = page.locator("[data-testid=empty-window-import-found]");
    await expect(found.locator("button")).toHaveCount(3);
    await expect(found.locator("button").nth(0)).toHaveAttribute(
      "data-testid",
      "empty-window-import-putty"
    );
    await expect(found.locator("button").nth(1)).toHaveAttribute(
      "data-testid",
      "empty-window-import-mobaxterm"
    );
    await expect(found.locator("button").nth(2)).toHaveAttribute(
      "data-testid",
      "empty-window-import-ssh-config"
    );
    for (const testid of [
      "empty-window-import-putty",
      "empty-window-import-mobaxterm",
      "empty-window-import-ssh-config",
      "empty-window-import-other",
      "empty-window-restore",
      "empty-window-privacy",
    ]) {
      await expect(page.locator(`[data-testid=${testid}]`)).toBeInViewport({ ratio: 1 });
    }
    const boxes = await found
      .locator("button")
      .evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().toJSON()));
    const same = (values: number[]) => Math.max(...values) - Math.min(...values) < 1;
    const oneRow = same(boxes.map((b) => b.top));
    const oneColumn =
      same(boxes.map((b) => b.left)) &&
      same(boxes.map((b) => b.width)) &&
      boxes.every((b, i) => i === 0 || b.top > boxes[i - 1].top);
    expect(oneRow || oneColumn, `found buttons: ${JSON.stringify(boxes)}`).toBe(true);
    await expect(page.locator("button.ui-btn--primary:visible")).toHaveText(["New connection"]);
    await captureThemes(page, testInfo, `start-screen-all-sources-${size}`, FOUND_THEMES);
  });
}

test("onboarding from a file says it needs a host-based connection first", async ({
  page,
}, testInfo) => {
  await boot(page);
  await page.evaluate(() => {
    void (
      window.__visual.store.getState() as unknown as {
        openSettingsTab: (o: { category: string }) => void;
      }
    ).openSettingsTab({ category: "import" });
  });
  const csv = page.locator("[data-testid=import-migration-csv-btn]");
  await expect(csv).toBeDisabled();
  await expect(page.locator("[data-testid=import-migration-csv-needs-template]")).toHaveText(
    "Needs one SSH or Telnet connection to copy settings from. Create one first."
  );
  const newConnection = page.locator("[data-testid=import-migration-csv-new-connection]");
  await expect(newConnection).toBeVisible();
  await page.locator("[data-testid=import-migration-inventory]").scrollIntoViewIfNeeded();
  await captureThemes(page, testInfo, "onboard-needs-template");
});

/** A shell definition saved on an agent, used at `lastUsedAt` when given. */
function agentShell(id: string, name: string, lastUsedAt?: number) {
  return {
    id,
    name,
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
    ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
  };
}

test("a profile with only agent connections is no first run: they are listed with their agent", async ({
  page,
}, testInfo) => {
  await boot(page, {
    populated: false,
    agentsOnly: true,
    agentDefinitions: {
      "agent-lab": [agentShell("def-lab", "Lab shell", 1_700_000_000_000)],
      "agent-edge": [agentShell("def-gw", "Gateway console")],
    },
  });
  const empty = page.locator("[data-testid=empty-window-state]");
  await expect(empty).toContainText("This window is empty");
  await expect(empty).not.toContainText("Start with a connection");
  await expect(page.locator("[data-testid=empty-window-new-connection]")).toHaveCount(0);
  const recent = page.locator("[data-testid=empty-window-recent]");
  await expect(recent).toContainText("Recent connections");
  // The used one first, then the rest in the sidebar's order.
  await expect(recent.locator("button")).toHaveCount(2);
  await expect(recent.locator("button").first()).toHaveAttribute(
    "data-testid",
    "empty-window-recent-agent-agent-lab-def-lab"
  );
  await expect(recent.locator("button").first()).toContainText("Lab shell");
  await expect(recent.locator("button").first()).toContainText(
    "On Raspberry Pi in the lab behind the office firewall"
  );
  await expect(recent.locator("button").nth(1)).toContainText("Gateway console");
  await captureThemes(page, testInfo, "agent-connections-only");
});
