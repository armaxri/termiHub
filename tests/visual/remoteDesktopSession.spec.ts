/**
 * #6934: the surfaces a user spends a remote-desktop or serial session in, for
 * the usability review. remoteDesktopConnect.spec.ts covers only the connect
 * and failure states; this spec captures the session itself:
 *
 * - the hover toolbar: keyboard released and captured, the keyboard hint's
 *   shared tooltip (#9770), view-only, a two-monitor session, the Files button
 *   in its warning and disabled states, and the scaling menu after the server
 *   refused to resize (#9768);
 * - Reconnecting (attempt n of N, the countdown, the last attempt's reason and
 *   Retry now, #9388) and the Session ended states, and (#7112)
 *   the whole window once a session ended, with the status bar's segment, and
 *   a background desktop tab's mark while it reconnects and once it ended;
 * - the clipboard panel: empty, with a pending remote change, and with remote
 *   files and an image;
 * - one toolbar popover at a time: Files opened while Clipboard was open
 *   (#9767);
 * - the Files popover, empty, with the pointer gone from the desktop and the
 *   toolbar still shown above it (#9292), and (#9287) with a dropped folder's upload as
 *   one folder row beside a failed file, listed first; the drop overlay (its words on a solid card, graded
 *   for 4.5:1 contrast, #8479) and the "Upload to folder" picker, listed and
 *   with a listing that failed;
 * - (#9556) the tab menu while the session is live (Disconnect) and once it
 *   ended (Reconnect);
 * - the first-frame wait and its timeout;
 * - (#9289) a tab moved in from another window: its picture wait, its
 *   timeout, and a full-frame request that failed;
 * - an open serial tab with its status chip, and its "…" menu's serial
 *   section with RTS locked by hardware flow control.
 *
 * The mock backend paints a stand-in desktop as the canvas's first frame
 * (harness/remoteDesktopFrames.ts); lifecycle states and clipboard changes
 * arrive through the mocked event bus. Each state is shot at 1280x800 and
 * 800x600, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts remoteDesktopSession --workers=1`.
 * The shots land in `test-results/screens/remote-desktop-session/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  settle,
  store,
} from "./captureKit";
import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualScenario } from "./harness/mockBackend";
import type { MockDesktop } from "./harness/remoteDesktopFrames";
import { contrastRatio } from "../../app/src/themes/contrast";

const STATES = {
  "toolbar-released":
    "A remote desktop just opened: where do my keystrokes go, and what can I do from the toolbar?",
  "toolbar-captured":
    "I clicked into the remote desktop: do I see that my keyboard goes there, and how to get it back?",
  "toolbar-scale-menu": "How is the desktop scaled, and which other scalings can I pick?",
  "toolbar-hint-tooltip":
    "Where do my keystrokes go, how do I get the keyboard back, and is that explained in the app's own look?",
  "toolbar-scale-refused":
    "The server would not resize to my tab: does the toolbar stop claiming Match window, and say why?",
  "popover-switch":
    "I had the clipboard open and opened Files: do I see one popover, not two on top of each other?",
  "toolbar-view-only": "I watch a desktop I may not control: is it clear that input is off?",
  "toolbar-monitors": "A session spans two monitors: can I tell which one I see and switch?",
  "toolbar-files-warning": "Files is offered, but its route has a problem: do I notice, and why?",
  "toolbar-files-disabled": "Files cannot work for this connection: is it clear why it is off?",
  "files-popover": "Send files to the remote desktop: where do they go, and how do I start?",
  "files-popover-pointer-away":
    "I left the desktop to pick files elsewhere: can I still close Files or disconnect?",
  "files-popover-transfers":
    "I dropped a folder and a file on the desktop: how far is the folder, and which upload failed?",
  "drop-overlay": "I drag two files over the remote desktop: what happens when I let go?",
  "upload-folder": "Upload into another folder: can I find it, go up, and start?",
  "upload-folder-error":
    "The folder could not be listed: do I understand why, and can I try again?",
  "clipboard-empty": "Open the clipboard panel with nothing copied: what can I do here?",
  "clipboard-pending":
    "I am editing clipboard text and the remote copied something new: do I notice, and can I take it?",
  "clipboard-files": "The remote copied files and an image: can I bring them to this computer?",
  "clipboard-empty-send-reason":
    "The clipboard box is empty: is Send off, and does it say why before I clear the remote's clipboard?",
  "clipboard-sent": "I sent text to the remote: do I see it worked right where I clicked?",
  reconnecting: "The connection dropped and termiHub retries: how far is it, can I stop it?",
  "session-ended": "The session dropped and no retry runs: what happened, what now?",
  "session-ended-auto-reconnect-off":
    "The session dropped and Auto-reconnect is off: do I see why it did not retry, and where to turn it on?",
  "session-ended-gave-up":
    "termiHub retried until it gave up: do I see that it tried, why it failed, and how to fix it?",
  "session-ended-by-server": "The remote signed me out: is it clear the server ended it?",
  "session-ended-window": "The session ended: does the status bar stop claiming a live resolution?",
  "background-reconnecting":
    "A desktop in a background tab dropped and retries: can I tell from its tab?",
  "background-session-ended":
    "A desktop in a background tab ended: can I tell from its tab, without clicking through?",
  "session-ended-by-user":
    "I disconnected the remote desktop myself: is it clear I ended it, and can I reconnect?",
  "tab-menu-live":
    "I want to leave this remote desktop but keep its tab: does the tab menu offer Disconnect?",
  "tab-menu-ended": "My remote desktop session ended: can I reconnect it from the tab menu?",
  "first-frame-wait": "Signed in, but no picture yet: is it still working, can I give up?",
  "first-frame-timed-out": "No picture after 20 s: what went wrong, what can I try?",
  "moved-view-wait":
    "I moved a desktop tab to another window: is it still connected, and is the picture coming?",
  "moved-view-timed-out":
    "The moved tab got no picture: is my session still there, and what can I try?",
  "moved-view-request-failed":
    "Asking for the moved tab's picture failed: what went wrong, and what can I try?",
  "serial-tab": "A serial console is open: which port and settings, and is it connected?",
  "serial-menu":
    "Control the serial line: send a break, set DTR, and why can't I change RTS right now?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("remote-desktop-session", STATES);

const SESSION = "rd-session";
const HOST = "desk.example";
const TAB = id("remote-desktop-tab");
const DESKTOP: MockDesktop = { width: 1280, height: 720 };

/**
 * #10075: a last-attempt cause in a centred overlay sits in the overlay's
 * column — centred under the headline, no wider than the connect screen's
 * hint (520 px) — with its Details centred under it.
 */
async function expectCauseCentred(page: Page, causeTestId: string): Promise<void> {
  const cause = page.locator(id(causeTestId));
  const heading = cause
    .locator("xpath=ancestor::*[contains(@class, 'ui-content-overlay')][1]")
    .locator(".ui-content-overlay__heading");
  const summary = cause.locator(".ui-disclosure__summary");
  const [c, h, s] = await Promise.all([
    cause.boundingBox(),
    heading.boundingBox(),
    summary.boundingBox(),
  ]);
  if (!c || !h || !s) throw new Error(`${causeTestId}: cause, heading or Details not laid out`);
  const mid = (b: { x: number; width: number }) => b.x + b.width / 2;
  expect(c.width).toBeLessThanOrEqual(520);
  expect(Math.abs(mid(c) - mid(h))).toBeLessThanOrEqual(2);
  expect(Math.abs(mid(s) - mid(h))).toBeLessThanOrEqual(2);
}
const TWO_MONITORS: MockDesktop = { width: 2560, height: 720, monitors: 2 };

/** A file route over SSH to the desktop's own host. */
const ROUTE = { kind: "ssh", host: HOST, user: "ana", sameHost: true };
const FILES_READY = {
  status: "ready",
  channel: ROUTE,
  agentId: null,
  defaultDir: "/home/ana/Desktop",
};

/** The side-channel folder the picker opens, and its sub-folders (#8479). */
const DESKTOP_DIR = "/home/ana/Desktop";
const FOLDER_ANSWERS = {
  remote_desktop_open_file_browser: { tabId: "rd-files", startDir: DESKTOP_DIR },
  session_list_files: ["Invoices", "Photos", "Projects", "Scans"].map((name) => ({
    name,
    path: `${DESKTOP_DIR}/${name}`,
    isDirectory: true,
    size: 0,
    modified: "2026-12-01T09:00:00Z",
    permissions: "drwxr-xr-x",
    writable: true,
  })),
};

/**
 * This session's uploads in the Files popover (#9287): a dropped folder
 * `photos/` with files landed, running and waiting, one folder group, and a
 * file dropped on its own that failed.
 */
const PHOTOS = { id: "rd-photos", name: "photos", destination: `${DESKTOP_DIR}/photos` };
function upload(name: string, fields: Record<string, unknown>): [string, unknown] {
  const transferId = `rd-up-${name}`;
  return [
    transferId,
    {
      id: transferId,
      sessionId: SESSION,
      direction: "upload",
      name,
      path: `${DESKTOP_DIR}/photos/${name}`,
      transferred: 0,
      totalBytes: 3_000_000,
      percent: 0,
      speedBytesPerSec: null,
      etaSeconds: null,
      group: PHOTOS,
      updatedAt: 1_790_000_000_000,
      ...fields,
    },
  ];
}
const RD_UPLOADS: Record<string, unknown> = Object.fromEntries([
  upload("beach.jpg", { state: "completed", transferred: 3_000_000, percent: 100 }),
  upload("dunes.jpg", { state: "completed", transferred: 3_000_000, percent: 100 }),
  upload("harbour.jpg", {
    state: "active",
    transferred: 1_200_000,
    percent: 40,
    speedBytesPerSec: 600_000,
    etaSeconds: 3,
  }),
  upload("sunset.jpg", { state: "queued" }),
  upload("report.pdf", {
    path: `${DESKTOP_DIR}/report.pdf`,
    group: undefined,
    state: "failed",
    error: "No space left on device (os error 28)",
    errorCode: "disk_full",
    errorSide: "remote",
  }),
]);

/** Resolve any CSS colour to `#rrggbb` through a canvas. */
async function toHex(page: Page, color: string): Promise<string> {
  return page.evaluate((c) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = c;
    return ctx.fillStyle;
  }, color);
}

/**
 * The drop overlay's words sit on an opaque card and reach 4.5:1 on it, so
 * they read whatever the remote picture behind them shows (#8479).
 */
async function expectReadableDropCard(page: Page, label: string): Promise<void> {
  const card = page.locator(`${id("remote-desktop-drop-overlay")} .rd-drop__card`);
  await expect(card).toBeVisible();
  const { bg, texts } = await card.evaluate((el) => ({
    bg: getComputedStyle(el).backgroundColor,
    texts: [...el.querySelectorAll<HTMLElement>(".rd-drop__title, .rd-drop__sub")].map((t) => ({
      text: t.textContent ?? "",
      color: getComputedStyle(t).color,
    })),
  }));
  const bgHex = await toHex(page, bg);
  // Opaque: nothing of the desktop shows through.
  expect(bgHex, `${label}: card background ${bg}`).toMatch(/^#[0-9a-f]{6}$/);
  expect(texts.length).toBeGreaterThan(0);
  for (const { text, color } of texts) {
    const ratio = contrastRatio(await toHex(page, color), bgHex);
    expect(ratio, `${label}: "${text}" ${color} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  }
}

/** What the session's backend answers, per capture. */
function scenario(answers: Record<string, unknown>, desktop?: MockDesktop): VisualScenario {
  return {
    remoteDesktop: desktop,
    answers: {
      remote_desktop_connect: SESSION,
      remote_desktop_monitor_layout: [],
      remote_desktop_file_channel: { status: "unavailable", reason: "notOffered" },
      remote_desktop_get_clipboard: null,
      remote_desktop_clipboard_image_info: { supported: true, image: null },
      remote_desktop_remote_clipboard_files: [],
      ...answers,
    },
  };
}

/** Open a remote-desktop tab and wait until its connect returned. */
async function openDesktop(
  page: Page,
  theme: string,
  s: VisualScenario,
  type: "rdp" | "vnc" = "rdp",
  settings: Record<string, unknown> = {},
  tabOptions: Record<string, unknown> = {}
): Promise<void> {
  await boot(page, s, theme);
  await store(
    page,
    "addTab",
    HOST,
    type,
    {
      type,
      config: { host: HOST, port: type === "rdp" ? 3389 : 5900, username: "ana", ...settings },
    },
    { contentType: "remote-desktop", ...tabOptions }
  );
  await page.waitForFunction(() =>
    (window.__VISUAL_INVOKED__ ?? []).includes("remote_desktop_connect")
  );
}

/** Emit one `remote-desktop-state` event for the session. */
async function state(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(
    ([sid, p]) =>
      window.__visual.emit("remote-desktop-state", {
        session_id: sid,
        reconnect_attempt: 0,
        ...p,
      }),
    [SESSION, payload] as const
  );
  await settle(page);
}

/** Hand a live desktop session over to this window, as a tab move does (#1904). */
async function openMovedDesktop(page: Page, theme: string, s: VisualScenario): Promise<void> {
  await boot(page, s, theme);
  await store(page, "hydrateHandoffTab", {
    tab: {
      sessionId: SESSION,
      title: HOST,
      connectionType: "rdp",
      contentType: "remote-desktop",
      config: { type: "rdp", config: { host: HOST, port: 3389, username: "ana" } },
    },
  });
  await page.waitForFunction(() =>
    (window.__VISUAL_INVOKED__ ?? []).includes("remote_desktop_request_full_frame")
  );
}

/** Bring the session up and wait until the desktop painted its first frame. */
async function live(page: Page): Promise<void> {
  await state(page, { state: "active" });
  await page.locator(id("remote-desktop-toolbar")).waitFor();
  await expect(page.locator(id("remote-desktop-overlay-first-frame"))).toHaveCount(0);
}

/** Each type's glyph, the one its tab and sidebar row draw (#8280). */
const TYPE_GLYPH = { rdp: "lucide-laptop", vnc: "lucide-screen-share" } as const;

/** The tab draws the type glyph, and `root` draws the same one and never the monitor. */
async function expectTypeGlyph(page: Page, type: "rdp" | "vnc", root: string): Promise<void> {
  const glyph = TYPE_GLYPH[type];
  await expect(page.locator("[role=tab]", { hasText: HOST }).locator(`svg.${glyph}`)).toHaveCount(
    1
  );
  await expect(page.locator(`${root} svg.${glyph}`).first()).toBeVisible();
  await expect(page.locator(`${root} svg.lucide-monitor`)).toHaveCount(0);
}

/** Put the pointer on the desktop, which shows the hover toolbar. */
async function hoverDesktop(page: Page): Promise<void> {
  const box = await page.locator(TAB).boundingBox();
  if (!box) throw new Error("remote-desktop tab has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.6, { steps: 4 });
  await expect(page.locator(id("remote-desktop-toolbar"))).toBeVisible();
}

/** Open the clipboard panel from the toolbar. */
async function openClipboard(page: Page): Promise<void> {
  await hoverDesktop(page);
  await page.locator(id("remote-desktop-clipboard-btn")).click();
  await page.locator(id("remote-desktop-clipboard-panel")).waitFor();
}

test.beforeAll(() => CAPTURES.writeIndex());

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`remote desktop session at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });
      const shoot = (page: Page, s: State, root = TAB) => CAPTURES.shoot(page, s, win, theme, root);

      test("toolbar with the keyboard released and captured", async ({ page }) => {
        await openDesktop(page, theme, scenario({}, DESKTOP));
        await live(page);
        await hoverDesktop(page);
        await expect(page.locator(id("remote-desktop-release-hint"))).toHaveAttribute(
          "data-state",
          "released"
        );
        // Disconnect is the unplug, as on every other surface (#8274).
        const disconnect = page.locator(id("remote-desktop-disconnect"));
        await expect(disconnect.locator("svg.lucide-unplug")).toHaveCount(1);
        await expect(disconnect.locator("svg.lucide-log-out")).toHaveCount(0);
        await shoot(page, "toolbar-released");

        await page.locator(`${TAB} canvas`).first().click();
        await hoverDesktop(page);
        await expect(page.locator(id("remote-desktop-release-hint"))).toHaveAttribute(
          "data-state",
          "captured"
        );
        // The pill on the canvas shows on capture, then fades so the steady
        // state leaves the remote's bottom edge (taskbar, dock) clear (#9888).
        const pill = page.locator(id("remote-desktop-capture-hint"));
        await expect(pill).toHaveText(/^Keyboard goes to the remote · press .+ to release$/);
        await expect(pill).toHaveAttribute("data-state", "faded", { timeout: 10_000 });
        await expect(pill).toHaveCSS("opacity", "0");
        await hoverDesktop(page);
        await shoot(page, "toolbar-captured");
      });

      test("scaling menu with the current mode ticked", async ({ page }) => {
        await openDesktop(page, theme, scenario({}, DESKTOP));
        await live(page);
        await hoverDesktop(page);
        // Inline, or in "More actions" when the window is narrow (#6938).
        const more = page.locator(id("remote-desktop-more"));
        if (await more.isVisible()) await more.click();
        // Send Ctrl+Alt+Del draws its own glyph, not the keyboard chip's (#8477).
        const cad = page.locator(id("remote-desktop-cad"));
        await expect(cad.locator("svg.lucide-shield-ellipsis")).toHaveCount(1);
        await expect(cad.locator("svg.lucide-keyboard")).toHaveCount(0);
        await page.locator(id("remote-desktop-scale")).click();
        const menu = page.locator(id("remote-desktop-scale-menu"));
        await expect(menu).toBeVisible();
        await expect(menu.locator(id("remote-desktop-scale-fit"))).toHaveAttribute(
          "aria-checked",
          "true"
        );
        await expect(menu.locator('[role="menuitemradio"]')).toHaveCount(3);
        await CAPTURES.shoot(page, "toolbar-scale-menu", win, theme, TAB);
        await menu.locator(id("remote-desktop-scale-pixel")).click();
        await hoverDesktop(page);
        await expect(page.locator(`${TAB} canvas`).first()).toBeVisible();
      });

      test("the keyboard hint explains itself in the shared tooltip (#9770)", async ({ page }) => {
        await openDesktop(page, theme, scenario({}, DESKTOP));
        await live(page);
        await hoverDesktop(page);
        const toolbar = page.locator(id("remote-desktop-toolbar"));
        // No native title anywhere in the toolbar.
        await expect(toolbar.locator("[title]")).toHaveCount(0);
        await page.locator(id("remote-desktop-release-hint")).hover();
        const tip = page.locator(".ui-tooltip__content");
        await expect(tip).toBeVisible();
        await expect(tip).toContainText("to release it again");
        await shoot(page, "toolbar-hint-tooltip", "body");
      });

      test("scaling after the server refused to resize (#9768)", async ({ page }) => {
        const refused = {
          code: "internal",
          message:
            "This VNC server does not support resizing the desktop from the client " +
            "(RFB ExtendedDesktopSize). Keeping 1280x720 and scaling it locally.",
        };
        await openDesktop(
          page,
          theme,
          { ...scenario({}, DESKTOP), rejects: { remote_desktop_resize: refused } },
          "vnc",
          { scaleMode: "match", resolutionMode: "dynamic" }
        );
        await live(page);
        await expect(page.locator(id("remote-desktop-scale-warning"))).toHaveCount(1, {
          timeout: 10_000,
        });
        await hoverDesktop(page);
        // Inline, or in "More actions" when the window is narrow (#6938).
        const more = page.locator(id("remote-desktop-more"));
        const narrow = await more.isVisible();
        if (narrow) await more.click();
        const scale = page.locator(id("remote-desktop-scale"));
        await expect(scale).toHaveAttribute("data-scale-mode", "fit");
        if (narrow) await scale.press("ArrowRight");
        else await scale.click();
        const menu = page.locator(id("remote-desktop-scale-menu"));
        await expect(menu.locator(id("remote-desktop-scale-fit"))).toHaveAttribute(
          "aria-checked",
          "true"
        );
        const match = menu.locator(id("remote-desktop-scale-match"));
        await expect(match).toHaveAttribute("aria-disabled", "true");
        await expect(match).toHaveAccessibleDescription(
          "This server can't change its screen size."
        );
        // The toast gives the menu's plain reason, never the protocol name (#9889).
        const toastText = page.locator("[data-sonner-toast]");
        await expect(toastText).toContainText("This server can't change its screen size.");
        await expect(toastText).not.toContainText("ExtendedDesktopSize");
        await match.focus();
        await shoot(page, "toolbar-scale-refused");
      });

      test("toolbar of a view-only session", async ({ page }) => {
        await openDesktop(page, theme, scenario({}, DESKTOP), "rdp", { viewOnly: true });
        await live(page);
        await hoverDesktop(page);
        await expect(page.locator(id("remote-desktop-viewonly"))).toBeVisible();
        // The badge stands with the host; Disconnect stays last (#8477).
        await expect(page.locator(`${id("remote-desktop-toolbar")} > :last-child`)).toHaveAttribute(
          "data-testid",
          "remote-desktop-disconnect"
        );
        await shoot(page, "toolbar-view-only");
      });

      test("toolbar of a two-monitor session", async ({ page }) => {
        const monitors = [
          { x: 0, y: 0, width: 1280, height: 720, primary: true, scale: 1 },
          { x: 1280, y: 0, width: 1280, height: 720, primary: false, scale: 1 },
        ];
        await openDesktop(
          page,
          theme,
          scenario({ remote_desktop_monitor_layout: monitors }, TWO_MONITORS),
          "rdp",
          { monitors: "custom", monitorCount: 2 }
        );
        await live(page);
        await hoverDesktop(page);
        await page.locator(id("remote-desktop-monitor")).click();
        await expect(page.locator(id("remote-desktop-monitor"))).toHaveText("1/2");
        await hoverDesktop(page);
        await shoot(page, "toolbar-monitors");
      });

      test("Files button in its warning and disabled states", async ({ page }) => {
        await openDesktop(
          page,
          theme,
          scenario(
            {
              remote_desktop_file_channel: {
                status: "degraded",
                channel: ROUTE,
                agentId: null,
                message: "SFTP is disabled on desk.example.",
              },
            },
            DESKTOP
          ),
          "vnc"
        );
        await live(page);
        await hoverDesktop(page);
        await expect(page.locator(id("remote-desktop-files-warning"))).toBeVisible();
        // A glyph, not a colour-only dot (#8477).
        await expect(
          page.locator(`${id("remote-desktop-files-warning")} svg.lucide-triangle-alert`)
        ).toHaveCount(1);
        await shoot(page, "toolbar-files-warning");
      });

      test("Files button with no file route", async ({ page }) => {
        await openDesktop(
          page,
          theme,
          scenario(
            { remote_desktop_file_channel: { status: "unavailable", reason: "noRoute" } },
            DESKTOP
          ),
          "vnc"
        );
        await live(page);
        await hoverDesktop(page);
        const files = page.locator(id("remote-desktop-files-btn"));
        await expect(files).toBeDisabled();
        // aria-disabled, so it stays keyboard-reachable, with its reason as
        // its description (#7622, #9023).
        await expect(files).toHaveAttribute("aria-disabled", "true");
        await expect(files).toHaveAccessibleDescription(/.+/);
        await shoot(page, "toolbar-files-disabled");
      });

      test("Files popover and drop overlay", async ({ page }) => {
        await openDesktop(
          page,
          theme,
          scenario({ remote_desktop_file_channel: FILES_READY }, DESKTOP),
          "vnc"
        );
        await live(page);
        await hoverDesktop(page);
        await page.locator(id("remote-desktop-files-btn")).click();
        await page.locator(id("remote-desktop-files")).waitFor();
        await expect(page.locator(id("remote-desktop-files-route"))).toBeVisible();
        // The Files button's own tooltip is held shut: it would cover the
        // popover's close button (#9292).
        await expect(page.locator(".ui-tooltip__content")).toHaveCount(0);
        await shoot(page, "files-popover");

        // The pointer leaves the desktop (to pick files in Finder, say): the
        // toolbar stays shown above the popover, so its Files toggle and
        // Disconnect stay in reach (#9292).
        await restPointer(page);
        await expect(page.locator(id("remote-desktop-toolbar"))).toHaveCSS("opacity", "1");
        await expect(page.locator(id("remote-desktop-files"))).toBeVisible();
        await shoot(page, "files-popover-pointer-away");

        await page.locator(id("remote-desktop-files-close")).click();
        await restPointer(page);
        const box = await page.locator(TAB).boundingBox();
        if (!box) throw new Error("remote-desktop tab has no box");
        const position = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const paths = ["/Users/ana/Documents/report.pdf", "/Users/ana/Pictures/diagram.png"];
        await page.evaluate(
          async ([p, pos]) => {
            await window.__visual.emit("tauri://drag-enter", { paths: p, position: pos });
            await window.__visual.emit("tauri://drag-over", { position: pos });
          },
          [paths, position] as const
        );
        await page.locator(id("remote-desktop-drop-overlay")).waitFor();
        await expectReadableDropCard(page, `${win.width}x${win.height} ${theme}`);
        await shoot(page, "drop-overlay");
      });

      test("Files and Clipboard popovers close each other (#9767)", async ({ page }) => {
        await openDesktop(
          page,
          theme,
          scenario({ remote_desktop_file_channel: FILES_READY }, DESKTOP),
          "vnc"
        );
        await live(page);
        await openClipboard(page);
        await page.locator(id("remote-desktop-clipboard-text")).fill("kubectl get pods -n web");
        await page.locator(id("remote-desktop-files-btn")).click();
        await page.locator(id("remote-desktop-files")).waitFor();
        await expect(page.locator(id("remote-desktop-clipboard-panel"))).toHaveCount(0);
        await expect(page.locator(id("remote-desktop-clipboard-btn"))).toHaveAttribute(
          "aria-pressed",
          "false"
        );
        await expect(page.locator(id("remote-desktop-files"))).toBeFocused();
        // The Files button draws its own glyph, not the File browser's folder (#9769).
        const files = page.locator(id("remote-desktop-files-btn"));
        await expect(files.locator("svg.lucide-files")).toHaveCount(1);
        await expect(files.locator("svg.lucide-folder-open")).toHaveCount(0);
        await restPointer(page);
        await shoot(page, "popover-switch");
        // The draft survived the switch.
        await page.locator(id("remote-desktop-clipboard-btn")).click();
        await expect(page.locator(id("remote-desktop-clipboard-text"))).toHaveValue(
          "kubectl get pods -n web"
        );
        await expect(page.locator(id("remote-desktop-files"))).toHaveCount(0);
      });

      test("Files popover with a folder upload and a failed file (#9287)", async ({ page }) => {
        await openDesktop(page, theme, {
          ...scenario({ remote_desktop_file_channel: FILES_READY }, DESKTOP),
          transfers: RD_UPLOADS,
        });
        await live(page);
        await hoverDesktop(page);
        await page.locator(id("remote-desktop-files-btn")).click();
        const list = page.locator(id("remote-desktop-files-transfers"));
        await list.waitFor();
        // The folder is one row; the failed file comes first (#8474).
        const rows = list.locator(':scope > [role="treeitem"] > [data-testid="transfer-row"]');
        await expect(rows).toHaveCount(2);
        await expect(rows.first().locator(id("transfer-row-name"))).toHaveText("report.pdf");
        const folder = list.locator(
          '[data-testid="transfer-folder"] > [data-testid="transfer-row"]'
        );
        await expect(folder.locator(id("transfer-row-name"))).toHaveText("photos");
        await expect(folder.locator(id("transfer-row-status"))).toHaveText("2 of 4 files");
        await expect(page.locator(id("remote-desktop-files-clear-finished"))).toBeEnabled();
        await shoot(page, "files-popover-transfers");
      });

      test("Upload to folder: listed, then a listing that failed (#8479)", async ({ page }) => {
        await openDesktop(
          page,
          theme,
          scenario({ remote_desktop_file_channel: FILES_READY, ...FOLDER_ANSWERS }, DESKTOP),
          "vnc"
        );
        await live(page);
        await hoverDesktop(page);
        await page.locator(id("remote-desktop-files-btn")).click();
        await page.locator(id("remote-desktop-files-upload-folder")).click();
        const dialog = id("remote-desktop-upload-folder-dialog");
        await expect(page.locator(id("remote-desktop-folder-picker-entry"))).toHaveCount(4);
        await expect(
          page.locator(`${id("remote-desktop-folder-picker-up")} svg.lucide-corner-left-up`)
        ).toBeVisible();
        await expect(page.locator(id("remote-desktop-upload-folder-submit"))).toBeEnabled();
        await shoot(page, "upload-folder", dialog);

        // The folder can no longer be read: the plain sentence naming the
        // folder that failed (#8804), the failure octagon and Retry, and no
        // files can be chosen for it.
        await page.evaluate(() => {
          const s = window.__VISUAL_SCENARIO__!;
          delete s.answers!.remote_desktop_open_file_browser;
          s.rejects = {
            remote_desktop_open_file_browser: "Permission denied (os error 13)",
          };
        });
        await page.locator(id("remote-desktop-folder-picker-entry")).first().click();
        const error = page.locator(id("remote-desktop-folder-picker-error"));
        await expect(error).toContainText("Couldn't open “Invoices”");
        await expect(page.locator(id("remote-desktop-folder-picker-error-retry"))).toBeVisible();
        await expect(page.locator(id("remote-desktop-upload-folder-submit"))).toBeDisabled();
        await shoot(page, "upload-folder-error", dialog);
      });

      test("clipboard panel: empty, then a pending remote change", async ({ page }) => {
        await openDesktop(page, theme, scenario({}, DESKTOP));
        await live(page);
        await openClipboard(page);
        await expect(page.locator(id("remote-desktop-clipboard-image"))).toBeVisible();
        await restPointer(page);
        await shoot(page, "clipboard-empty");

        await page.locator(id("remote-desktop-clipboard-text")).fill("kubectl get pods -n web");
        await page.evaluate(
          (sid) =>
            window.__visual.emit("remote-desktop-clipboard", {
              session_id: sid,
              text: "C:\\Users\\ana\\Documents\\Quarterly report.xlsx",
            }),
          SESSION
        );
        await page.locator(id("remote-desktop-clipboard-changed")).waitFor();
        await restPointer(page);
        await shoot(page, "clipboard-pending");
      });

      test("clipboard panel with remote files and an image", async ({ page }) => {
        const files = [
          "Quarterly report.xlsx",
          "Meeting notes 2026-12-08.docx",
          "Screenshots",
          "a-very-long-export-file-name-from-the-finance-system-2026-q4-final-v3.csv",
        ].map((name, index) => ({
          name,
          relativePath: null,
          size: name === "Screenshots" ? null : 48_213 * (index + 1),
          isDir: name === "Screenshots",
          index,
        }));
        await openDesktop(
          page,
          theme,
          scenario(
            {
              remote_desktop_get_clipboard: "\\\\fileserver\\finance\\2026\\Q4",
              remote_desktop_clipboard_image_info: {
                supported: true,
                image: { width: 1920, height: 1080 },
              },
              remote_desktop_remote_clipboard_files: files,
            },
            DESKTOP
          )
        );
        await live(page);
        await openClipboard(page);
        await page.locator(id("remote-desktop-clipboard-files")).waitFor();
        await page.locator(id("remote-desktop-clipboard-copy-image")).waitFor();
        await restPointer(page);
        await shoot(page, "clipboard-files");
      });

      test("clipboard panel: empty Send says why, a send confirms in place (#9887)", async ({
        page,
      }) => {
        await openDesktop(page, theme, scenario({ remote_desktop_send_clipboard: true }, DESKTOP));
        await live(page);
        await openClipboard(page);
        await expect(page.locator(id("remote-desktop-clipboard-image"))).toBeVisible();
        // An empty box has nothing to send: Send is off and its tooltip says why.
        const send = page.locator(id("remote-desktop-clipboard-send"));
        await expect(send).toHaveAttribute("aria-disabled", "true");
        await expect(page.locator(id("remote-desktop-clipboard-copy-text"))).toHaveAttribute(
          "aria-disabled",
          "true"
        );
        await send.hover();
        const tip = page.locator(".ui-tooltip__content");
        await expect(tip).toContainText("Type or paste text to send");
        // The tooltip floats over the text box by design.
        await CAPTURES.shoot(page, "clipboard-empty-send-reason", win, theme, "body", [
          {
            kind: "text-overlap",
            match: /Type or paste text to send/,
            why: "the off-reason tooltip floats over the text box",
          },
        ]);

        // With text, Send runs and the popover confirms it under the buttons.
        await page.locator(id("remote-desktop-clipboard-text")).fill("kubectl get pods -n web");
        await send.click();
        await expect(page.locator(id("remote-desktop-clipboard-text-status"))).toHaveText(
          "Text sent to remote"
        );
        await restPointer(page);
        await shoot(page, "clipboard-sent");
      });

      for (const type of ["rdp", "vnc"] as const) {
        test(`a ${type} session draws its type glyph on every surface (#8280)`, async ({
          page,
        }) => {
          await openDesktop(page, theme, scenario({}, DESKTOP), type);
          await live(page);
          await hoverDesktop(page);
          await expectTypeGlyph(page, type, ".rd-toolbar__host");
          await expectTypeGlyph(page, type, id("status-bar-remote-desktop"));

          await state(page, { state: "reconnecting", reconnect_attempt: 2 });
          const reconnecting = id("remote-desktop-overlay-reconnecting");
          await page.locator(reconnecting).waitFor();
          await expectTypeGlyph(page, type, `${reconnecting} ${id("connect-progress-ring")}`);
          await expectTypeGlyph(page, type, `${reconnecting} .ui-chip__icon`);
          await expectTypeGlyph(page, type, id("status-bar-remote-desktop"));
        });
      }

      test("Reconnecting and the three Session ended states", async ({ page }) => {
        await openDesktop(page, theme, scenario({}, DESKTOP));
        await live(page);
        await restPointer(page);

        // #9388: a waiting reconnect counts down to its next attempt, says why
        // the last one failed and offers Retry now, like a terminal's strip.
        await state(page, {
          state: "reconnecting",
          reconnect_attempt: 2,
          next_attempt_in_ms: 30_000,
          message: `RDP TCP connect to ${HOST}:3389 failed: Connection refused (os error 61)`,
          code: "refused",
        });
        const reconnecting = page.locator(id("remote-desktop-overlay-reconnecting"));
        await reconnecting.waitFor();
        // #9771: a busy screen shows no host chip, so the headline names it.
        await expect(reconnecting.locator(".ui-content-overlay__heading")).toHaveText(
          `Reconnecting to ${HOST}…`
        );
        await expect(page.locator(id("remote-desktop-reconnect-countdown"))).toHaveText(
          /^Attempt 2 of 10 · next try in (30|29)s$/
        );
        await expect(
          page.locator(id("remote-desktop-reconnect-last-attempt-reason"))
        ).toContainText("Last attempt:");
        await expectCauseCentred(page, "remote-desktop-reconnect-last-attempt-reason");
        await expect(page.locator(id("remote-desktop-retry-now"))).toBeVisible();
        await expect(page.locator(id("remote-desktop-stop-reconnecting"))).toBeVisible();
        await shoot(page, "reconnecting");
        await page.locator(id("remote-desktop-retry-now")).click();
        await expect
          .poll(() =>
            page.evaluate(() =>
              (window.__VISUAL_INVOKED__ ?? []).includes("remote_desktop_retry_reconnect_now")
            )
          )
          .toBe(true);

        await state(page, {
          state: "disconnected",
          message: "The connection to desk.example was lost.",
        });
        await expect(page.locator(id("remote-desktop-overlay-error"))).toContainText(
          "Session ended"
        );
        // #7113: the cause is a plain sentence and Reconnect is the focused primary.
        await expect(page.locator(id("remote-desktop-ended-cause"))).toHaveText(
          "The connection to desk.example was lost."
        );
        await expect(page.locator(id("remote-desktop-reconnect"))).toBeFocused();
        // #8279: a lost link draws the terminal's dropped-link icon in its
        // warning tone, never the failure octagon, and the tab mark agrees.
        const hero = page.locator(`${id("remote-desktop-overlay-error")} svg.rd-overlay__icon`);
        const mark = page.locator("[role=tab]", { hasText: HOST }).locator(".tab__state-dot svg");
        await expect(hero).toHaveClass(/\blucide-wifi-off\b/);
        await expect(hero).toHaveClass(/\brd-overlay__icon--warning\b/);
        await expect(hero).not.toHaveClass(/\blucide-octagon-x\b/);
        await expect(mark).toHaveClass(/\blucide-wifi-off\b/);
        // #8478: the same circled hero and type and host chips as every other
        // state, so it says which desktop ended.
        const ended = page.locator(id("remote-desktop-overlay-error"));
        await expect(ended.locator(".ui-connect-progress__badge svg.rd-overlay__icon")).toHaveCount(
          1
        );
        await expect(ended.locator(".ui-chip")).toHaveText(["RDP", HOST]);
        await expectTypeGlyph(page, "rdp", `${id("remote-desktop-overlay-error")} .ui-chip__icon`);
        await shoot(page, "session-ended");

        // One heading for every ended state; the cause line says who ended it.
        // A server that ended the session on purpose (a logoff) is a clean
        // end: not the terminal's "The server closed the connection.", a link
        // closing under a session, which draws wifi-off (#8279).
        await state(page, { state: "serverClosed" });
        await expect(page.locator(id("remote-desktop-ended-cause"))).toHaveText(
          `${HOST} ended the session.`
        );
        await expect(page.locator(id("remote-desktop-overlay-error"))).not.toContainText(
          "Session ended by the server"
        );
        // The terminal's session-end icon for the same cause, never power (#8274).
        await expect(hero).toHaveClass(/\blucide-circle-check\b/);
        await expect(hero).not.toHaveClass(/\blucide-power\b/);
        await expect(mark).toHaveClass(/\blucide-circle-check\b/);
        await shoot(page, "session-ended-by-server");

        await state(page, { state: "closed" });
        await expect(page.locator(id("remote-desktop-ended-cause"))).toHaveText(
          `You disconnected from ${HOST}.`
        );
        await expect(ended.locator(".ui-chip")).toHaveText(["RDP", HOST]);
        await expect(hero).toHaveClass(/\blucide-unplug\b/);
        await expect(mark).toHaveClass(/\blucide-unplug\b/);
        await shoot(page, "session-ended-by-user");
      });

      test("Session ended says why no retry runs (#9544)", async ({ page }) => {
        // Auto-reconnect off on a saved connection: the terminal strip's note
        // and its link to the switch, under the cause line.
        await openDesktop(
          page,
          theme,
          scenario({}, DESKTOP),
          "rdp",
          { autoReconnect: false },
          { connectionId: "conn-desk" }
        );
        await live(page);
        await restPointer(page);
        await state(page, { state: "disconnected" });
        await expect(page.locator(id("remote-desktop-ended-cause"))).toHaveText(
          `The connection to ${HOST} was lost.`
        );
        await expect(page.locator(id("remote-desktop-auto-reconnect-off"))).toHaveText(
          "Auto-reconnect is off for this connection. Turn on auto-reconnect…"
        );
        await expect(page.locator(id("remote-desktop-turn-on-auto-reconnect"))).toBeVisible();
        await expect(page.locator(id("remote-desktop-reconnect"))).toBeFocused();
        await shoot(page, "session-ended-auto-reconnect-off");

        // A spent budget says how often termiHub tried, then the last
        // attempt's cause in plain words, with the raw text behind Details
        // and the reconnecting screen's next steps after Reconnect (#9886).
        await state(page, {
          state: "disconnected",
          reconnect_attempt: 10,
          message: `Reconnect failed after 10 attempts: RDP TCP connect to ${HOST}:3389 failed: Connection refused (os error 61)`,
          code: "refused",
        });
        await expect(page.locator(id("remote-desktop-reconnect-gave-up"))).toHaveText(
          "termiHub tried 10 times and stopped."
        );
        await expect(page.locator(id("remote-desktop-auto-reconnect-off"))).toHaveCount(0);
        const lastError = page.locator(id("remote-desktop-ended-last-error"));
        await expect(lastError).toContainText("nothing is accepting connections on this port");
        await expect(lastError.locator(id("terminal-connection-error-details"))).toBeVisible();
        await expectCauseCentred(page, "remote-desktop-ended-last-error");
        await expect(page.locator(id("remote-desktop-ended-edit"))).toBeVisible();
        await expect(page.locator(id("remote-desktop-reconnect"))).toBeFocused();
        await shoot(page, "session-ended-gave-up");
      });

      test("the status bar and a background tab follow the session's state (#7112)", async ({
        page,
      }) => {
        await openDesktop(page, theme, scenario({}, DESKTOP));
        await live(page);
        await restPointer(page);
        const segment = page.locator(id("status-bar-remote-desktop"));
        await expect(segment).toContainText("1280×720");

        await state(page, { state: "serverClosed" });
        await expect(segment).toHaveText(`${HOST}:3389 · Session ended`);
        await shoot(page, "session-ended-window", "body");

        // Bring it back, then put another tab in front of it.
        await state(page, { state: "active" });
        await expect(segment).toContainText("1280×720");
        await store(page, "openSettingsTab");
        await expect(segment).toHaveCount(0);
        const mark = page.locator("[role=tab]", { hasText: HOST }).locator(".tab__state-dot");

        await state(page, { state: "reconnecting", reconnect_attempt: 2 });
        await expect(mark).toHaveAttribute("aria-label", "Reconnecting");
        await restPointer(page);
        await shoot(page, "background-reconnecting", "body");

        await state(page, { state: "disconnected" });
        await expect(mark).toHaveAttribute("aria-label", "Session ended");
        // #8279: a lost link's tab mark is the dropped-link icon, not the unplug.
        await expect(mark.locator("svg")).toHaveClass(/\blucide-wifi-off\b/);
        await restPointer(page);
        await shoot(page, "background-session-ended", "body");
      });

      test("the tab menu offers Disconnect while live and Reconnect once ended (#9556)", async ({
        page,
      }) => {
        await openDesktop(page, theme, scenario({}, DESKTOP));
        await live(page);
        await restPointer(page);
        const tab = page.locator("[role=tab]", { hasText: HOST });
        const disconnect = page.locator(id("tab-context-disconnect"));
        const reconnect = page.locator(id("tab-context-session-action"));

        await tab.click({ button: "right" });
        await expect(disconnect).toBeVisible();
        await expect(disconnect).toContainText("Disconnect");
        await expect(reconnect).toHaveCount(0);
        await shoot(page, "tab-menu-live", "body");
        await page.keyboard.press("Escape");
        await expect(disconnect).toHaveCount(0);

        await state(page, { state: "closed" });
        await expect(page.locator(id("remote-desktop-ended-cause"))).toHaveText(
          `You disconnected from ${HOST}.`
        );
        await tab.click({ button: "right" });
        await expect(reconnect).toBeVisible();
        await expect(reconnect).toContainText("Reconnect");
        await expect(disconnect).toHaveCount(0);
        await shoot(page, "tab-menu-ended", "body");
        await page.keyboard.press("Escape");
      });

      test("first-frame wait and its timeout", async ({ page }) => {
        await page.clock.install();
        // No desktop: the session is up, but no frame ever arrives. Opened
        // from a saved connection, so the timeout offers Edit connection (#8478).
        await openDesktop(page, theme, scenario({}), "rdp", {}, { connectionId: "conn-desk" });
        await state(page, { state: "active" });
        await page.locator(id("remote-desktop-overlay-first-frame")).waitFor();
        const mark = page.locator("[role=tab]", { hasText: HOST }).locator(".tab__state-dot");
        await page.clock.runFor(3_000);
        await expectTypeGlyph(
          page,
          "rdp",
          `${id("remote-desktop-overlay-first-frame")} ${id("connect-progress-ring")}`
        );
        await expectTypeGlyph(
          page,
          "rdp",
          `${id("remote-desktop-overlay-first-frame")} .ui-chip__icon`
        );
        await restPointer(page);
        await shoot(page, "first-frame-wait");

        await page.clock.runFor(20_000);
        const noFrame = page.locator(id("remote-desktop-overlay-no-frame"));
        await noFrame.waitFor();
        // #8260: no picture is a failed connect: the red octagon, not an amber clock.
        await expect(noFrame.locator(".ui-connect-progress")).toHaveAttribute(
          "data-tone",
          "failure"
        );
        await expect(
          noFrame.locator(".ui-connect-progress__badge svg.lucide-octagon-x")
        ).toHaveCount(1);
        // #8261: the tab agrees with the overlay — the failure glyph, not the
        // connected dot.
        await expect(mark).toHaveClass(/tab__state-dot--failed/);
        await expect(mark).toHaveAttribute("aria-label", "Connection failed");
        // #8478: the advice is the plain hint, not the red raw-error box, and
        // the display settings it points at are one click away.
        await expect(noFrame.locator(".ui-connect-progress__error")).toHaveCount(0);
        await expect(noFrame.locator(".terminal-connection-overlay__hint-text")).toContainText(
          "display settings"
        );
        await expect(page.locator(id("remote-desktop-first-frame-edit"))).toBeVisible();
        await restPointer(page);
        await shoot(page, "first-frame-timed-out");
      });

      test("moved-tab picture wait and its timeout (#9289)", async ({ page }) => {
        await page.clock.install();
        // No desktop: the moved session never sends its picture.
        await openMovedDesktop(page, theme, scenario({}));
        const wait = page.locator(id("remote-desktop-moved-view"));
        await wait.waitFor();
        await expect(wait).toContainText(`Showing ${HOST} in this window`);
        await expect(wait).not.toContainText(/reconnecting/i);
        await page.clock.runFor(3_000);
        await expectTypeGlyph(page, "rdp", `${id("remote-desktop-moved-view")} .ui-chip__icon`);
        await restPointer(page);
        await shoot(page, "moved-view-wait");

        await page.clock.runFor(20_000);
        const resting = page.locator(id("remote-desktop-moved-no-frame"));
        await resting.waitFor();
        await expect(resting).toContainText("No picture in this window");
        await expect(page.locator(id("remote-desktop-moved-request-frame"))).toBeFocused();
        await expect(page.locator(id("remote-desktop-moved-reconnect"))).toBeVisible();
        await expect(page.locator(id("remote-desktop-moved-close-tab"))).toBeVisible();
        const mark = page.locator("[role=tab]", { hasText: HOST }).locator(".tab__state-dot");
        await expect(mark).toHaveClass(/tab__state-dot--failed/);
        await restPointer(page);
        await shoot(page, "moved-view-timed-out");

        // Requesting the picture again waits anew.
        await page.locator(id("remote-desktop-moved-request-frame")).click();
        await expect(page.locator(id("remote-desktop-moved-view"))).toBeVisible();
      });

      test("moved-tab picture request that failed (#9289)", async ({ page }) => {
        await openMovedDesktop(page, theme, {
          ...scenario({}),
          rejects: {
            remote_desktop_request_full_frame: {
              code: "not_found",
              message: "remote desktop session rd-session has no frame channel",
            },
          },
        });
        const resting = page.locator(id("remote-desktop-moved-no-frame"));
        await resting.waitFor();
        await expect(resting).toContainText("No picture in this window");
        await expect(page.locator(id("terminal-connection-error-details"))).toBeVisible();
        await restPointer(page);
        await shoot(page, "moved-view-request-failed");
      });

      test("serial tab with its status chip and line menu", async ({ page }) => {
        await boot(
          page,
          {
            terminal: true,
            answers: { get_serial_line_state: { dtr: true, rts: true, rtsFlowControlled: true } },
          },
          theme
        );
        await store(
          page,
          "addTab",
          "Bench console",
          "serial",
          {
            type: "serial",
            config: {
              port: "/dev/tty.usbserial-A10K3ZQ1",
              baudRate: 115200,
              dataBits: 8,
              parity: "none",
              stopBits: 1,
              flowControl: "hardware",
            },
          },
          { contentType: "terminal" }
        );
        await page.waitForFunction(() =>
          (window.__VISUAL_INVOKED__ ?? []).includes("create_connection")
        );
        const bootLog = [
          "U-Boot 2024.01 (Nov 12 2026 - 09:14:02 +0000)",
          "",
          "DRAM:  512 MiB",
          "Loading kernel from mmc 0:1 ...",
          "Starting kernel ...",
          "",
          "bench-01 login: ",
        ].join("\r\n");
        await page.evaluate(
          ([sid, data]) =>
            window.__visual.emit("terminal-output", {
              session_id: sid,
              data: btoa(data),
            }),
          [VISUAL_SESSION_ID, bootLog] as const
        );
        await expect(page.locator(id("status-bar-serial"))).toContainText("115200 8N1");
        await restPointer(page);
        await shoot(page, "serial-tab", "body");

        await page.locator(id("terminal-view-more-actions")).click();
        await page.locator(id("terminal-view-serial-rts")).waitFor();
        await expect(page.locator(id("terminal-view-serial-rts"))).toHaveAttribute(
          "data-disabled",
          ""
        );
        await shoot(page, "serial-menu", "[role=menu]");
      });
    });
  }
}
