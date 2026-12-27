/**
 * #7099: a saved server's files are one step away. A saved SSH connection's
 * context menu offers Browse files and Open transfer view; the empty File
 * browser offers Browse this computer and the saved connections that browse
 * files; the command palette finds Open transfer view…, Show transfers and
 * Browse files on…, whose sub-picker lists those connections. #9597: a
 * connected FTP tab (no terminal) offers Browse files and Open transfer view,
 * and the connect shows the File browser beside it. Screenshots and
 * `index.json` land in screens/files-entry-points/ for review.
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

const DIR = join(SCREENS, "files-entry-points");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const SSH = {
  id: "files-web1",
  name: "Web server",
  folderId: null,
  // Used last, so it leads the empty File browser's recent connections.
  lastUsedAt: 1_900_000_000_000,
  config: { type: "ssh", config: { host: "web1.example.com", port: 22, username: "deploy" } },
};
const SERIAL = {
  id: "files-console",
  name: "Router console",
  folderId: null,
  config: { type: "serial", config: { port: "/dev/ttyUSB0", baudRate: 115200 } },
};
const FTP = {
  id: "files-ftp",
  name: "Downloads mirror",
  folderId: null,
  // FTPS, so the connect asks nothing first (plain FTP warns, #1335).
  config: {
    type: "ftp",
    config: { host: "mirror.example.com", port: 21, username: "anonymous", tlsMode: "explicit" },
  },
};
const STATES = {
  "connection-menu-files":
    "A saved SSH connection's context menu: Browse files and Open transfer view sit right " +
    "below Connect.",
  "file-browser-empty":
    "The File browser with no tab open: New terminal, Browse this computer, and the saved " +
    "connections that browse files, most recently used first (the serial console is not " +
    "listed).",
  "palette-transfers":
    "The command palette searched for 'transfer': Open transfer view… and Show transfers.",
  "palette-browse-files-picker":
    "Browse files on… chosen in the palette: a sub-picker lists the saved connections that " +
    "browse files.",
  "file-browser-tab-connected":
    "An FTP connection (no terminal) connected from the Connections sidebar: the sidebar " +
    "switched to the File browser, and the tab offers Browse files (focused) and Open " +
    "transfer view.",
} as const;
type State = keyof typeof STATES;
const id = (testId: string) => `[data-testid="${testId}"]`;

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
  await page.addInitScript(
    ({ connections }) => {
      window.__VISUAL_SCENARIO__ = {
        populated: true,
        builtinTypes: true,
        extraConnections: connections,
      };
    },
    { connections: [SSH, SERIAL, FTP] }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.locator(id(`connection-item-${SSH.id}`)).waitFor();
}

/** Call a store action by name, as the app's own callers would. */
async function storeCall(page: Page, action: string, ...args: unknown[]): Promise<void> {
  await page.evaluate(
    ({ action, args }) =>
      (window.__visual.store.getState() as unknown as Record<string, (...a: unknown[]) => void>)[
        action
      ](...args),
    { action, args }
  );
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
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
    test.describe(`files entry points at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shot(page: Page, state: State): Promise<void> {
        await settle(page);
        await page.screenshot({ path: join(DIR, `${state}--${size}--${theme}.png`) });
      }

      test("a saved connection's menu browses its files", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id(`connection-item-${SSH.id}`)).click({ button: "right" });
        await expect(page.locator(id("context-connection-browse-files"))).toHaveText(
          "Browse files"
        );
        await expect(page.locator(id("context-connection-transfer-view"))).toHaveText(
          "Open transfer view"
        );
        await shot(page, "connection-menu-files");
        await page.keyboard.press("Escape");

        // A serial console has no file system: neither entry.
        await page.locator(id(`connection-item-${SERIAL.id}`)).click({ button: "right" });
        await expect(page.locator(id("context-connection-edit"))).toBeVisible();
        await expect(page.locator(id("context-connection-browse-files"))).toHaveCount(0);
      });

      test("the empty File browser offers this computer and saved connections", async ({
        page,
      }) => {
        await boot(page, theme);
        await storeCall(page, "setSidebarView", "files");
        const sidebar = page.locator(id("sidebar"));
        await expect(sidebar.locator(id("file-browser-placeholder-new-terminal"))).toBeVisible();
        await expect(sidebar.locator(id("file-browser-placeholder-browse-local"))).toHaveText(
          "Browse this computer"
        );
        await expect(
          sidebar.locator(id(`file-browser-placeholder-connection-${SSH.id}`))
        ).toBeVisible();
        await expect(
          sidebar.locator(id(`file-browser-placeholder-connection-${SERIAL.id}`))
        ).toHaveCount(0);
        await shot(page, "file-browser-empty");
      });

      test("a connected FTP tab offers its files", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id(`connection-item-${FTP.id}`)).dblclick();
        const tab = page.locator(id("file-browser-tab-connected"));
        await expect(tab).toContainText("Downloads mirror browses files");
        const browse = page.locator(id("file-browser-tab-browse-files"));
        await expect(browse).toHaveText("Browse files");
        await expect(browse).toHaveClass(/ui-btn--primary/);
        await expect(browse).toBeFocused();
        await expect(page.locator(id("file-browser-tab-transfer-view"))).toHaveText(
          "Open transfer view"
        );
        // The connect revealed the File browser beside the tab.
        await expect(page.locator("aside.sidebar")).toHaveAttribute("data-view", "files");
        await shot(page, "file-browser-tab-connected");
      });

      test("the palette opens the transfer view, transfers and a connection's files", async ({
        page,
      }) => {
        await boot(page, theme);
        await storeCall(page, "setCommandPaletteOpen", true);
        const input = page.locator(id("command-palette-input"));
        await input.fill("transfer");
        await expect(
          page.locator(id("command-palette-item-command:open-transfer-view"))
        ).toContainText("Open transfer view…");
        await expect(page.locator(id("command-palette-item-command:show-transfers"))).toContainText(
          "Show transfers"
        );
        await shot(page, "palette-transfers");

        await input.fill("browse files on");
        await input.press("Enter");
        await expect(page.locator(id("command-palette-picker"))).toContainText("Browse files on…");
        await expect(page.locator(id(`command-palette-item-browse-files:${SSH.id}`))).toBeVisible();
        await expect(
          page.locator(id(`command-palette-item-browse-files:${SERIAL.id}`))
        ).toHaveCount(0);
        await shot(page, "palette-browse-files-picker");
      });
    });
  }
}
