/**
 * #7328: the transfer view opened before any remote connection. Its empty
 * remote pane names the next step and offers it: the saved connections it can
 * browse, each a button that connects it. Before, the pane only said to open
 * a connection, with its picker disabled.
 *
 * Screenshots land in screens/transfer-view-empty-remote/ for human review, in
 * the dark and light themes.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "./visualTest";

import { parkPointer } from "./parkPointer";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const tid = (page: Page, id: string) => page.locator(`[data-testid="${id}"]`);

const SCENARIO: VisualScenario = {
  populated: true,
  // The real built-in types: SSH browses files, a local shell is this computer.
  builtinTypes: true,
  extraConnections: [
    {
      id: "tv-files",
      name: "files.example.com",
      folderId: null,
      config: { type: "ssh", config: { host: "files.example.com", port: 22, username: "ops" } },
    },
    {
      id: "tv-backup",
      name: "Backup server in the Frankfurt datacenter",
      folderId: null,
      config: { type: "ssh", config: { host: "backup.example.com", port: 22, username: "ops" } },
    },
  ],
};

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function shot(page: Page, testInfo: TestInfo, name: string, label: string): Promise<void> {
  await settle(page);
  const file = join(SCREENS, "transfer-view-empty-remote", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(label, { path: file, contentType: "image/png" });
}

for (const theme of ["dark", "light"] as const) {
  test(`the empty remote pane offers the connections it can browse (${theme})`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript((sc) => {
      window.__VISUAL_SCENARIO__ = sc;
    }, SCENARIO);
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await tid(page, "connection-item-tv-files").waitFor();
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await page.evaluate(() => {
      const state = window.__visual.store.getState() as unknown as {
        openTransferViewTab(meta: { remoteTabId: string | null }): void;
      };
      state.openTransferViewTab({ remoteTabId: null });
    });
    await tid(page, "transfer-view").waitFor();

    await expect(tid(page, "transfer-view-no-remote")).toHaveText(
      "Connect a saved connection to browse it here."
    );
    const list = tid(page, "transfer-view-connect-list");
    await expect(list).toContainText("Connect and browse");
    const choice = tid(page, "transfer-view-connect-tv-files");
    await expect(choice).toBeVisible();
    await expect(choice).toHaveAttribute("aria-label", "Connect and browse files.example.com");
    // Every choice stays inside the pane, a long name included.
    const pane = await tid(page, "transfer-pane-remote-placeholder").boundingBox();
    for (const button of await list.locator("button").all()) {
      const box = await button.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(pane!.x - 1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(pane!.x + pane!.width + 1);
    }
    await shot(page, testInfo, `choices-${theme}`, `the remote pane's choices (${theme})`);

    // Choosing one connects it; the pane then waits for that connection.
    await choice.click();
    await expect(tid(page, "connection-item-tv-files")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const state = window.__visual.store.getState() as unknown as {
            tabContent: Record<string, { connectionId?: string }>;
          };
          return Object.values(state.tabContent).some((t) => t.connectionId === "tv-files");
        })
      )
      .toBe(true);
  });
}

// #7547: with nothing open and nothing saved that browses files, the pane
// offers a new connection, and the arrows read as off and say why.
test("with nothing to browse the pane offers a new connection (#7547)", async ({
  page,
}, testInfo) => {
  await page.addInitScript(
    (sc) => {
      window.__VISUAL_SCENARIO__ = sc;
    },
    {
      populated: false,
      builtinTypes: true,
      // A file to press F5 on (#9291).
      answers: {
        local_list_dir: [
          {
            name: "notes.txt",
            path: "/home/visual/notes.txt",
            isDirectory: false,
            size: 1_834,
            modified: "2026-12-17T11:17:46Z",
            permissions: "-rw-r--r--",
            writable: true,
          },
        ],
      },
    } satisfies VisualScenario
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      openTransferViewTab(meta: { remoteTabId: string | null }): void;
    };
    state.openTransferViewTab({ remoteTabId: null });
  });
  await tid(page, "transfer-view").waitFor();

  await expect(tid(page, "transfer-view-new-connection")).toHaveText("New connection…");
  const toRemote = tid(page, "transfer-view-copy-to-remote");
  await expect(toRemote).toBeDisabled();
  // Off with a reason (#9023): the name is the action, the reason its description.
  await expect(toRemote).toHaveAttribute(
    "aria-label",
    "Copy selected local items to the remote folder"
  );
  await expect(toRemote).toHaveAccessibleDescription("Open a remote connection first");
  await expect(tid(page, "transfer-view-copy-to-local")).toBeDisabled();
  // A disabled arrow keeps no raised surface: it must not look clickable.
  const background = await toRemote.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(background).toBe("rgba(0, 0, 0, 0)");
  await toRemote.hover();
  await expect(page.locator(".ui-tooltip__content").first()).toContainText(
    "Open a remote connection first"
  );
  await shot(page, testInfo, "no-connections", "the remote pane with nothing to browse");

  // F5 with nowhere to copy to says why in the pane, in the arrow's words (#9291).
  await parkPointer(page);
  await tid(page, "transfer-pane-local-list").locator('[role="option"]').first().focus();
  await page.keyboard.press("F5");
  const refusal = tid(page, "transfer-pane-local-copy-refusal");
  await expect(refusal).toHaveText("Open a remote connection first");
  await expect(refusal).toHaveAttribute("role", "status");
  await shot(page, testInfo, "f5-refused", "F5 with no remote says why in the local pane");
});

// #7426: an 800x600 window with the sidebar open left each pane 216px side by
// side. #9054: the sidebar now leaves the row beside the transfer view (its
// drawer still opens from the activity bar), so the panes sit side by side,
// each at least 240px wide and inside the window.
test("an 800x600 window keeps each pane wide enough to read (#7426, #9054)", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.addInitScript((sc) => {
    window.__VISUAL_SCENARIO__ = sc;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await tid(page, "connection-item-tv-files").waitFor();
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      openTransferViewTab(meta: { remoteTabId: string | null }): void;
    };
    state.openTransferViewTab({ remoteTabId: null });
  });
  await tid(page, "transfer-view").waitFor();
  const local = (await tid(page, "transfer-pane-local").boundingBox())!;
  const remote = (await tid(page, "transfer-pane-remote").boundingBox())!;
  for (const pane of [local, remote]) {
    expect(pane.width).toBeGreaterThanOrEqual(240);
    expect(pane.x + pane.width).toBeLessThanOrEqual(801);
    expect(pane.y + pane.height).toBeLessThanOrEqual(601);
  }
  // Side by side: the remote pane starts right of the local one.
  expect(remote.x).toBeGreaterThanOrEqual(local.x + local.width - 1);
  await shot(page, testInfo, "narrow-800x600", "the transfer view in an 800x600 window");
});
