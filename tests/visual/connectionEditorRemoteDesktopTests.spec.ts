/**
 * #10239: the connection editor's Test result line for VNC and RDP, which
 * connectionEditorTypes.spec.ts does not capture (it shows Telnet's reached,
 * refused and canceled, and SSH's failures). VNC: signed in, refused and a
 * rejected sign-in. RDP: signed in over NLA, reached over TLS with the
 * sign-in not checked (#9104), refused and a rejected sign-in. Each at the
 * default and the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts connectionEditorRemoteDesktopTests --workers=1`.
 * The shots land in `test-results/screens/editor-remote-desktop-tests/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  store,
} from "./captureKit";
import { TEST_HOSTS } from "./harness/editorTypeIds";
import type { VisualScenario } from "./harness/mockBackend";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';

interface TypeInfo {
  typeId: string;
  schema: { groups: { fields: { key: string; default?: unknown }[] }[] };
}

const TYPES: TypeInfo[] = JSON.parse(
  readFileSync(join(import.meta.dirname, "harness", "builtinConnectionTypes.json"), "utf8")
);

/** A saved connection in the wire shape, holding its type's schema defaults. */
function row(name: string, type: string, config: Record<string, unknown>) {
  const fields = TYPES.find((t) => t.typeId === type)?.schema.groups.flatMap((g) => g.fields);
  const defaults = Object.fromEntries(
    (fields ?? []).filter((f) => f.default !== undefined).map((f) => [f.key, f.default])
  );
  return {
    id: `Work/${name}`,
    name,
    folderId: "Work",
    config: { type, config: { ...defaults, ...config } },
  };
}

const VNC = row("Lab screen", "vnc", { host: "lab-screen.example.com", port: 5900 });
const RDP_NLA = row("Build desktop", "rdp", {
  host: "build-win.example.com",
  port: 3389,
  username: "builder",
  domain: "CORP",
  securityMode: "nla",
});
const RDP_TLS = row("Kiosk desktop", "rdp", {
  host: "kiosk-win.example.com",
  port: 3389,
  username: "kiosk",
  securityMode: "tls",
});

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  extraConnections: [VNC, RDP_NLA, RDP_TLS],
};

type State =
  | "vnc-signed-in"
  | "vnc-refused"
  | "vnc-auth-failed"
  | "rdp-signed-in"
  | "rdp-sign-in-unchecked"
  | "rdp-refused"
  | "rdp-auth-failed";

const STATES: Record<State, string> = {
  "vnc-signed-in": "Test a VNC connection that answers: did it sign in, and was anything saved?",
  "vnc-refused": "Test a VNC connection whose port is closed: what went wrong, what do I check?",
  "vnc-auth-failed": "Test a VNC connection whose password the server rejects: what do I fix?",
  "rdp-signed-in":
    "Test an RDP connection over NLA: did it sign in as my user, and was anything saved?",
  "rdp-sign-in-unchecked":
    "Test an RDP connection over TLS: is it clear the sign-in was not checked yet?",
  "rdp-refused": "Test an RDP connection whose port is closed: what went wrong, what do I check?",
  "rdp-auth-failed":
    "Test an RDP connection whose password the server rejects: what do I fix, and where?",
};

const CAPTURES = new CaptureSet("editor-remote-desktop-tests", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

/**
 * Open a seeded connection's editor, type a password so the Test needs no
 * prompt, point it at `host` when given, run its Test and wait for `outcome`.
 */
async function runTest(
  page: Page,
  connectionId: string,
  outcome: "success" | "failed",
  host?: string
): Promise<void> {
  await store(page, "openConnectionEditorTab", connectionId);
  const test = page.locator(`${EDITOR} ${id("connection-editor-test")}`);
  await expect(test).toBeVisible();
  await page.locator(`${EDITOR} ${id("field-password")}`).fill("lab-password");
  if (host !== undefined) await page.locator(`${EDITOR} ${id("field-host")}`).fill(host);
  await test.click();
  await expect(test).toHaveAttribute("data-test-outcome", outcome);
}

/** The success line: it names what the Test reached and says nothing was saved (#6673). */
async function expectReached(page: Page, says: string): Promise<void> {
  const result = page.locator(`${EDITOR} ${id("connection-editor-test-result")}`);
  await expect(result).toBeVisible();
  await expect(result).toContainText(says);
  await expect(result).toContainText("Nothing was saved.");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
}

/** The failure line: inside the editor, with its heading and a "Go to" link, and no toast (#6645). */
async function expectFailure(page: Page, heading: string, goTo: string): Promise<void> {
  const result = page.locator(`${EDITOR} ${id("connection-editor-test-result")}`);
  await expect(result).toBeVisible();
  await expect(result).toHaveAttribute("data-kind", "error");
  await expect(result).toContainText(heading);
  await expect(page.locator(`${EDITOR} ${id("connection-editor-test-fix")}`)).toHaveText(goTo);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`VNC and RDP Test results at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      // Each on a fresh page, so no result of an earlier test shows.
      test("VNC: signed in", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runTest(page, VNC.id, "success");
        await expectReached(page, "Signed in to lab-screen.example.com:5900");
        await restPointer(page);
        await CAPTURES.shoot(page, "vnc-signed-in", win, theme, EDITOR);
      });

      test("VNC: refused", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runTest(page, VNC.id, "failed", TEST_HOSTS.refused);
        await expectFailure(page, "Connection refused", "Go to Port");
        await restPointer(page);
        await CAPTURES.shoot(page, "vnc-refused", win, theme, EDITOR);
      });

      test("VNC: sign-in rejected", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runTest(page, VNC.id, "failed", TEST_HOSTS.authFailed);
        // #10256: it should point at Password, as this connection has no user.
        await expectFailure(page, "Sign-in rejected", "Go to Username");
        await restPointer(page);
        await CAPTURES.shoot(page, "vnc-auth-failed", win, theme, EDITOR);
      });

      test("RDP: signed in over NLA", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runTest(page, RDP_NLA.id, "success");
        await expectReached(page, "Signed in as builder on build-win.example.com:3389");
        await restPointer(page);
        await CAPTURES.shoot(page, "rdp-signed-in", win, theme, EDITOR);
      });

      test("RDP: reached over TLS, sign-in not checked", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runTest(page, RDP_TLS.id, "success");
        await expectReached(page, "Reached kiosk-win.example.com:3389 · sign-in not checked");
        await restPointer(page);
        await CAPTURES.shoot(page, "rdp-sign-in-unchecked", win, theme, EDITOR);
      });

      test("RDP: refused", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runTest(page, RDP_NLA.id, "failed", TEST_HOSTS.refused);
        await expectFailure(page, "Connection refused", "Go to Port");
        await restPointer(page);
        await CAPTURES.shoot(page, "rdp-refused", win, theme, EDITOR);
      });

      test("RDP: sign-in rejected", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runTest(page, RDP_NLA.id, "failed", TEST_HOSTS.authFailed);
        await expectFailure(page, "Sign-in rejected", "Go to Username");
        await restPointer(page);
        await CAPTURES.shoot(page, "rdp-auth-failed", win, theme, EDITOR);
      });
    });
  }
}
