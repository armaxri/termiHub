/**
 * #9290: the transfer view's Remote connection picker, open, with two twin
 * sessions of one saved connection and a remote desktop whose file route is
 * ready. Twins read as the tab strip shows them (`web-01`, `web-01 (2)`), each
 * option carries the tab's connection icon and whose files it browses, and the
 * remote desktop is listed by its route (`desk.example · SFTP`). Before, the
 * picker listed two plain "web-01" rows with no icon and left the desktop out.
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

const SCENARIO: VisualScenario = {
  builtinTypes: true,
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

    await page.locator(id("transfer-view-remote-picker")).click();
    const listbox = page.locator(id("transfer-view-remote-picker-listbox"));
    await listbox.waitFor();
    const options = listbox.locator('[role="option"]');
    await expect(options).toHaveCount(3);
    const twinA = listbox.locator(id("transfer-view-remote-option-tab-web-a"));
    const twinB = listbox.locator(id("transfer-view-remote-option-tab-web-b"));
    await expect(twinA.locator(".transfer-view__remote-option")).toHaveText("web-01");
    await expect(twinB.locator(".transfer-view__remote-option")).toHaveText("web-01 (2)");
    for (const twin of [twinA, twinB]) {
      await expect(twin).toContainText("deploy@web-01.example (SFTP)");
    }
    await expect(listbox.locator('[role="option"]', { hasText: `${DESK} · SFTP` })).toContainText(
      `ana@${DESK}`
    );
    // Every option draws its tab's connection icon.
    await expect(listbox.locator(".transfer-view__remote-option svg[data-icon]")).toHaveCount(3);
    await shot(page, testInfo, `picker-open-${theme}`, `the open remote picker (${theme})`);
  });
}
