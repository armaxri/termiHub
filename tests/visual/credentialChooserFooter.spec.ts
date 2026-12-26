/**
 * #9049: the storage chooser's "Set a master password" step, opened by ticking
 * a save control, reads Back … "Not for this connection" · "Set master
 * password" on one footer row. The longer dismiss label had pushed the row one
 * pixel past the dialog's width on macOS, so Back wrapped onto a row of its own
 * above the two actions.
 *
 * Checked at 800x600 and 1280x800, and in a narrow window that caps the
 * dialog below its width; shots go to `screens/credential-chooser/`. The
 * step also shows the shared strength meter for the new password (#9317).
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const SIZES = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
  // Narrow: the window caps the wide dialog below its 640 px.
  { width: 600, height: 600 },
] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;
const CHOOSER = id("credential-storage-chooser");
const BACK = id("credential-storage-chooser-back");
const DISMISS = id("credential-storage-chooser-cancel");
const CREATE = id("credential-storage-chooser-continue");

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function openVaultStep(page: Page): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { credentialStore: { mode: "none", status: "unavailable" } } as VisualScenario
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(async () => {
    const state = window.__visual.store.getState() as unknown as {
      loadCredentialStoreStatus(): Promise<void>;
      requestStorageChoice(purpose?: string): Promise<unknown>;
    };
    await state.loadCredentialStoreStatus();
    // Opened by a save control, so the dismiss action reads "Not for this connection".
    void state.requestStorageChoice("save");
  });
  await page.locator(CHOOSER).waitFor();
  await page.locator(id("credential-storage-chooser-option-master_password")).click();
  await page.locator(CREATE).click();
  await page.locator(id("credential-storage-chooser-master-password-input")).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

async function shoot(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const file = join(SCREENS, "credential-chooser", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(name, { path: file, contentType: "image/png" });
}

test("the vault step's footer keeps Back, the dismiss action and the primary on one row", async ({
  page,
}, testInfo) => {
  await openVaultStep(page);
  await expect(page.locator(DISMISS)).toHaveText("Not for this connection");
  await expect(page.locator(CREATE)).toHaveText("Set master password");

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await settle(page);
    const [back, dismiss, create] = await Promise.all(
      [BACK, DISMISS, CREATE].map((sel) => page.locator(sel).boundingBox())
    );
    expect(
      back && dismiss && create,
      `${size.width}x${size.height}: a button is missing`
    ).toBeTruthy();
    const label = `${size.width}x${size.height}`;
    // One row: the three top edges match.
    expect(Math.abs(back!.y - dismiss!.y), `${label}: Back and the dismiss action`).toBeLessThan(1);
    expect(
      Math.abs(dismiss!.y - create!.y),
      `${label}: the dismiss action and the primary`
    ).toBeLessThan(1);
    // Back first, the primary last, Back set apart at the left edge.
    expect(back!.x + back!.width).toBeLessThan(dismiss!.x);
    expect(dismiss!.x + dismiss!.width).toBeLessThan(create!.x);
    // Every button inside the dialog.
    const dialog = await page.locator(CHOOSER).boundingBox();
    expect(back!.x).toBeGreaterThanOrEqual(dialog!.x);
    expect(create!.x + create!.width).toBeLessThanOrEqual(dialog!.x + dialog!.width);
    await shoot(page, `vault-step-footer-${label}`, testInfo);
  }
});

test("the vault step rates the master password with the shared strength meter (#9317)", async ({
  page,
}, testInfo) => {
  await openVaultStep(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator(id("credential-storage-chooser-master-password-input")).fill("Password1");
  await page
    .locator(id("credential-storage-chooser-master-password-confirm-input"))
    .fill("Password1");
  // Advice only: a weak password reads weak and the checklist still passes.
  await expect(
    page.locator(id("credential-storage-chooser-master-password-strength"))
  ).toHaveAttribute("data-strength", "weak");
  await expect(
    page.locator(id("credential-storage-chooser-master-password-checklist-length"))
  ).toHaveAttribute("data-met", "true");
  await expect(page.locator(CREATE)).toBeEnabled();
  await settle(page);
  await shoot(page, "vault-step-strength-1280x800", testInfo);
});
