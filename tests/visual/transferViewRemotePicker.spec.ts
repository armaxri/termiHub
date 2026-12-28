/**
 * #9290: the transfer view's Remote connection picker, open, with two twin
 * sessions of one saved connection and a remote desktop whose file route is
 * ready. Twins read as the tab strip shows them (`web-01`, `web-01 (2)`), each
 * option carries the tab's connection icon and whose files it browses, and the
 * remote desktop is listed by its route (`desk.example · SFTP`). Before, the
 * picker listed two plain "web-01" rows with no icon and left the desktop out.
 *
 *
 * #9744: the picker also lists the saved connections that are not open, in a
 * searchable Saved group under the Open tabs, so a second server can be
 * connected and browsed from the view. Typing narrows both groups.
 *
 * Screenshots land in screens/transfer-view-remote-picker/ for human review.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts transferViewRemotePicker --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { boot, id, settle, store } from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";

const DESK = "desk.example";
const ROUTE = { kind: "ssh", host: DESK, user: "ana", sameHost: true };

/** Saved connections the Saved group lists (#9744). */
const SAVED = [
  {
    id: "saved-backup",
    name: "Backup vault",
    folderId: null,
    config: { type: "ssh", config: { host: "vault.example", port: 22, username: "ana" } },
  },
  {
    id: "saved-stage",
    name: "Staging web",
    folderId: null,
    config: { type: "ssh", config: { host: "stage.example", port: 22, username: "deploy" } },
  },
];

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  extraConnections: SAVED,
  remoteDesktop: { width: 1280, height: 720 },
  answers: {
    remote_desktop_connect: "rd-session",
    remote_desktop_monitor_layout: [],
    remote_desktop_file_channel: {
      status: "ready",
      channel: ROUTE,
      agentId: null,
      defaultDir: "/home/ana/Desktop",
    },
    remote_desktop_get_clipboard: null,
    remote_desktop_clipboard_image_info: { supported: true, image: null },
    remote_desktop_remote_clipboard_files: [],
    session_list_files: [],
    session_supports_transfer_queue: true,
    session_keeps_raw_names: false,
  },
};

test.use({ viewport: { width: 1100, height: 720 } });

async function shot(page: Page, testInfo: TestInfo, name: string, label: string): Promise<void> {
  await settle(page);
  const file = join(SCREENS, "transfer-view-remote-picker", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(label, { path: file, contentType: "image/png" });
}

/** Open a VNC desktop and bring it live, so its tab resolves its file route. */
async function openDesktop(page: Page): Promise<void> {
  await store(
    page,
    "addTab",
    DESK,
    "vnc",
    { type: "vnc", config: { host: DESK, port: 5900, username: "ana" } },
    { contentType: "remote-desktop" }
  );
  await page.waitForFunction(() =>
    (window.__VISUAL_INVOKED__ ?? []).includes("remote_desktop_connect")
  );
  await page.evaluate(() =>
    window.__visual.emit("remote-desktop-state", {
      session_id: "rd-session",
      reconnect_attempt: 0,
      state: "active",
    })
  );
  await page.waitForFunction(() =>
    (window.__VISUAL_INVOKED__ ?? []).includes("remote_desktop_file_channel")
  );
}

/** Add two connected terminal tabs of one saved connection, as twins. */
async function addTwins(page: Page): Promise<void> {
  await page.evaluate(() => {
    const store = window.__visual.store as unknown as {
      getState(): { tabContent: Record<string, unknown> };
      setState(patch: Record<string, unknown>): void;
    };
    const twin = (id: string, sessionId: string) => ({
      id,
      sessionId,
      title: "web-01",
      connectionType: "ssh",
      contentType: "terminal",
      connectionId: "conn-web",
      config: { type: "ssh", config: { host: "web-01.example", username: "deploy" } },
    });
    store.setState({
      tabContent: {
        ...store.getState().tabContent,
        "tab-web-a": twin("tab-web-a", "s-web-a"),
        "tab-web-b": twin("tab-web-b", "s-web-b"),
      },
    });
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`the remote picker tells twins apart and lists a ready desktop (${theme})`, async ({
    page,
  }, testInfo) => {
    await boot(page, SCENARIO, theme);
    await openDesktop(page);
    await addTwins(page);
    await store(page, "openTransferViewTab", { remoteTabId: null });
    await page.locator(id("transfer-view")).waitFor();

    await page.locator(id("transfer-view-remote-picker-toggle")).click();
    const listbox = page.locator(id("transfer-view-remote-picker-listbox"));
    await listbox.waitFor();
    const groups = listbox.locator('[role="group"]');
    const open = groups.nth(0);
    const saved = groups.nth(1);
    await expect(listbox.locator(".ui-combobox__group-label")).toHaveText(["Open", "Saved"]);
    await expect(open.locator('[role="option"]')).toHaveCount(3);
    const option = (value: string) => listbox.locator(`[data-value="${value}"]`);
    const twinA = option("tab:tab-web-a");
    const twinB = option("tab:tab-web-b");
    await expect(twinA.locator(".ui-combobox__option-label")).toHaveText("web-01");
    await expect(twinB.locator(".ui-combobox__option-label")).toHaveText("web-01 (2)");
    for (const twin of [twinA, twinB]) {
      await expect(twin).toContainText("deploy@web-01.example (SFTP)");
    }
    await expect(open.locator('[role="option"]', { hasText: `${DESK} · SFTP` })).toContainText(
      `ana@${DESK}`
    );
    // Every open option draws its tab's connection icon.
    await expect(open.locator(".ui-combobox__option-label svg[data-icon]")).toHaveCount(3);
    // #9744: the saved connections not open, each with its icon and host.
    for (const c of SAVED) {
      const row = saved.locator(`[data-value="saved:${c.id}"]`);
      await expect(row).toContainText(c.name);
      await expect(row).toContainText(c.config.config.host);
      await expect(row.locator("svg[data-icon]")).toHaveCount(1);
    }
    await shot(page, testInfo, `picker-open-${theme}`, `the open remote picker (${theme})`);
  });
}

test.describe("at 800x600 (#9744)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  for (const theme of ["dark", "light"] as const) {
    test(`the picker lists and searches saved connections (${theme})`, async ({
      page,
    }, testInfo) => {
      await boot(page, SCENARIO, theme);
      await addTwins(page);
      await store(page, "openTransferViewTab", { remoteTabId: "tab-web-a" });
      await page.locator(id("transfer-view")).waitFor();

      await page.locator(id("transfer-view-remote-picker-toggle")).click();
      const listbox = page.locator(id("transfer-view-remote-picker-listbox"));
      await listbox.waitFor();
      await expect(listbox.locator(".ui-combobox__group-label")).toHaveText(["Open", "Saved"]);
      await shot(page, testInfo, `picker-saved-800-${theme}`, `Open and Saved groups (${theme})`);

      await page.locator(id("transfer-view-remote-picker")).fill("vault");
      await expect(listbox.locator('[role="option"]')).toHaveCount(1);
      await expect(listbox.locator('[data-value="saved:saved-backup"]')).toBeVisible();
      await shot(page, testInfo, `picker-search-800-${theme}`, `a search narrows it (${theme})`);
    });
  }
});
