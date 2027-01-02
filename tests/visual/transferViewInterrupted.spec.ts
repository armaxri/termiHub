/**
 * #9134: a transfer-view copy of several items that fails on one stops with
 * the shared batch interruption: the toast names what failed, why, and what
 * was not tried yet, and offers Continue and Stop. Stop ends it with a summary
 * that counts what was copied, what failed and what was not tried.
 *
 * #10182: the destination folder is read-only, so the rest will fail too:
 * Stop leads and the toast says so. The summary after Stop offers Try again.
 *
 * Three remote files are copied onto this computer over a byte-based session
 * whose download refuses, at 1280x800 and 800x600, dark and light.
 * Screenshots land in screens/transfer-view-interrupted/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "./visualTest";

import { parkPointer } from "./parkPointer";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

// Every shot shows the failure toast of an interrupted copy on purpose (#10070).
test.use({ failureToastInShots: true });

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const tid = (page: Page, id: string) => page.locator(`[data-testid="${id}"]`);

const NAMES = ["access.log", "error.log", "metrics.csv"];

function remoteEntry(name: string) {
  return {
    name,
    path: `/srv/app/${name}`,
    isDirectory: false,
    size: 1_834,
    modified: "2026-12-17T11:17:46Z",
    permissions: "-rw-r--r--",
    writable: true,
  };
}

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  answers: {
    local_list_dir: [],
    session_list_files: NAMES.map(remoteEntry),
    session_supports_transfer_queue: false,
    session_keeps_raw_names: false,
  },
  rejects: {
    session_download_to_local_file: "Permission denied: /home/visual/logs is read-only",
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

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await settle(page);
  const file = join(SCREENS, "transfer-view-interrupted", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(name, { path: file, contentType: "image/png" });
}

/** Open the transfer view paired with an SSH session. */
async function openPaired(page: Page, theme: string): Promise<void> {
  await page.addInitScript((sc) => {
    window.__VISUAL_SCENARIO__ = sc;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.evaluate(() => {
    const store = window.__visual.store as unknown as {
      getState(): {
        tabContent: Record<string, unknown>;
        openTransferViewTab(meta: {
          remoteTabId: string | null;
          localPath?: string;
          remotePath?: string;
        }): void;
      };
      setState(patch: Record<string, unknown>): void;
    };
    store.setState({
      tabContent: {
        ...store.getState().tabContent,
        "tab-ssh": {
          id: "tab-ssh",
          sessionId: "s1",
          title: "files.example.com",
          connectionType: "ssh",
          contentType: "terminal",
          config: { type: "ssh", config: { host: "files.example.com" } },
        },
      },
    });
    store.getState().openTransferViewTab({
      remoteTabId: "tab-ssh",
      localPath: "/home/visual/logs",
      remotePath: "/srv/app",
    });
  });
  await tid(page, `transfer-pane-remote-row-${NAMES[0]}`).waitFor();
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 800, height: 600 },
]) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of ["dark", "light"] as const) {
    test(`a failed item interrupts a several-item copy at ${size} (${theme})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await openPaired(page, theme);
      await tid(page, `transfer-pane-remote-row-${NAMES[0]}`).click();
      await tid(page, `transfer-pane-remote-row-${NAMES[2]}`).click({ modifiers: ["Shift"] });
      // The live arrow names its count and folder, and is filled; the off one
      // is flat, so they differ by more than a faint tint (#9291).
      const toLocal = tid(page, "transfer-view-copy-to-local");
      await expect(toLocal).toHaveAttribute("aria-label", "Copy 3 items to /home/visual/logs");
      const fill = (id: string) =>
        tid(page, id).evaluate((el) => getComputedStyle(el).backgroundColor);
      const off = await fill("transfer-view-copy-to-remote");
      expect(off).toBe("rgba(0, 0, 0, 0)");
      expect(await fill("transfer-view-copy-to-local")).not.toBe(off);
      await toLocal.click();

      const interrupted = tid(page, "transfer-batch-interrupted");
      await expect(interrupted).toContainText("Couldn't copy “access.log”");
      await expect(interrupted).toContainText("Not tried yet: “error.log” and “metrics.csv”.");
      await expect(interrupted).toContainText("The rest will likely fail for the same reason.");
      // Stop leads: the primary button, right of Continue (#10182).
      const stopBox = await tid(page, "transfer-batch-stop").boundingBox();
      const continueBox = await tid(page, "transfer-batch-continue").boundingBox();
      expect(stopBox!.x).toBeGreaterThan(continueBox!.x);
      await expect(tid(page, "transfer-batch-continue")).toHaveText("Continue");
      await expect(tid(page, "transfer-batch-stop")).toHaveText("Stop");
      await shot(page, testInfo, `interrupted-${size}-${theme}`);

      await tid(page, "transfer-batch-stop").click();
      // Off the copy buttons, so their tooltip stays out of the shot.
      await parkPointer(page);
      await expect(page.getByText("Copied 0 of 3 items to /home/visual/logs")).toBeVisible();
      await expect(
        page.getByText("1 failed: “access.log”. 2 not tried: “error.log” and “metrics.csv”.")
      ).toBeVisible();
      await expect(tid(page, "transfer-batch-try-again")).toHaveText("Try again");
      await shot(page, testInfo, `stopped-${size}-${theme}`);
    });
  }
}
