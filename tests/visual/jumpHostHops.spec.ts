/**
 * Jump-host hops in the connection editor (#9447, #10057), in the rendered app
 * with the real SSH schema: the target's Host, Port, Username and sign-in
 * method, then a two-hop chain whose first hop is typed in (address, user, SSH
 * key) and whose second uses a saved connection. Each card's head holds Move
 * up / Move down and Remove as shared Buttons, a move swaps the hops in the
 * route, Remove offers Undo through the shared undo toast, and a refused Save
 * marks the hop field it needs. Each state at the default and the minimum
 * window, in dark and light.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts jumpHostHops --workers=1`.
 * The shots land in `test-results/screens/jump-host-hops/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id as testId,
  restPointer,
  store,
} from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

const CONNECTION_ID = "jump-hops-db";
const BASTION_ID = "jump-hops-inner-bastion";
const EDITOR = '.connection-editor:not([style*="display: none"])';
const id = (tid: string) => `${EDITOR} ${testId(tid)}`;

type State =
  | "target"
  | "two-hop-chain"
  | "inline-hop"
  | "saved-hop"
  | "removed-undo-toast"
  | "hop-field-error";

const CAPTURES = new CaptureSet<State>("jump-host-hops", {
  target: "Edit an SSH connection that goes through two jump hosts: where does it connect to?",
  "two-hop-chain":
    "Set up the two jump hosts: one typed in with its own key, one from a saved connection.",
  "inline-hop": "Type in a jump host: address, port, user and the key it signs in with.",
  "saved-hop": "Use a saved connection as a jump host: which one, and what does it bring?",
  "removed-undo-toast": "I removed a hop by mistake: can I get it back?",
  "hop-field-error": "I cleared a hop's address and pressed Save: what is missing, and where?",
});

const SCENARIO: VisualScenario = {
  populated: true,
  builtinTypes: true,
  extraConnections: [
    {
      id: BASTION_ID,
      name: "Inner bastion",
      folderId: null,
      config: {
        type: "ssh",
        config: { host: "inner.example.com", port: 2222, username: "jump", authMethod: "agent" },
      },
    },
    {
      id: CONNECTION_ID,
      name: "db behind two bastions",
      folderId: null,
      config: {
        type: "ssh",
        config: {
          host: "db.internal",
          port: 22,
          username: "ops",
          authMethod: "agent",
          proxyJump: [
            {
              host: "outer.example.com",
              port: 22,
              username: "jump",
              authMethod: "key",
              keyPath: "~/.ssh/id_ed25519_jump",
            },
            { connectionId: BASTION_ID },
          ],
        },
      },
    },
  ],
};

test.beforeAll(() => CAPTURES.writeIndex());

/** Open the chained connection's editor and wait for its hop cards. */
async function openEditor(page: Page): Promise<void> {
  await store(page, "openConnectionEditorTab", CONNECTION_ID);
  await page.locator(id("jump-host-card-1")).waitFor();
}

/**
 * Scroll `tid` to the top of the editor's own scroll area, with no focus ring
 * left. Only that area moves: `scrollIntoView` would also scroll the split
 * view and cut off the editor's header.
 */
async function scrollToTop(page: Page, tid: string): Promise<void> {
  await page.locator(id(tid)).evaluate((el) => {
    (document.activeElement as HTMLElement | null)?.blur();
    let scroller = el.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    if (!scroller) return;
    scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  });
}

const remove = (page: Page, i: number) => page.locator(id(`jump-host-remove-${i}`));

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`jump-host hops at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("the target and the two hop cards", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page);
        // The target section renders from the real schema (#10057).
        await expect(page.locator(id("connection-editor-type-select"))).toContainText("SSH");
        await expect(page.locator(id("field-host"))).toHaveValue("db.internal");
        await expect(page.locator(id("field-username"))).toHaveValue("ops");
        await scrollToTop(page, "form-group-connection");
        await restPointer(page);
        await CAPTURES.shoot(page, "target", win, theme, EDITOR);

        // Hop 1 typed in: address, port, user, method and key path.
        await expect(page.locator(id("jump-host-host-0"))).toHaveValue("outer.example.com");
        await expect(page.locator(id("jump-host-port-0"))).toHaveValue("22");
        await expect(page.locator(id("jump-host-username-0"))).toHaveValue("jump");
        await expect(
          page.locator(EDITOR).getByRole("combobox", { name: "Hop 1 key path" })
        ).toHaveValue("~/.ssh/id_ed25519_jump");
        // Hop 2 from a saved connection, picked by name.
        await expect(page.locator(id("jump-host-connection-1"))).toContainText("Inner bastion");
        await expect(page.locator(id("jump-host-host-1"))).toHaveCount(0);
        // Each card's head: Move up / Move down and Remove, all shared Buttons.
        const card0 = page.locator(id("jump-host-card-0"));
        await expect(card0.locator(testId("jump-host-move-up"))).toBeDisabled();
        await expect(card0.locator(testId("jump-host-move-down"))).toBeEnabled();
        await expect(remove(page, 0)).toHaveAccessibleName("Remove Hop 1 (outer.example.com)");
        await expect(remove(page, 0)).toHaveClass(/ui-btn--danger/);
        await scrollToTop(page, "jump-host-section");
        await restPointer(page);
        await CAPTURES.shoot(page, "two-hop-chain", win, theme, EDITOR);
        await scrollToTop(page, "jump-host-card-0");
        await restPointer(page);
        await CAPTURES.shoot(page, "inline-hop", win, theme, EDITOR);
        await scrollToTop(page, "jump-host-card-1");
        await restPointer(page);
        await CAPTURES.shoot(page, "saved-hop", win, theme, EDITOR);
      });

      test("a move reorders the hops, and Remove offers Undo", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page);
        const card0 = page.locator(id("jump-host-card-0"));
        await card0.locator(testId("jump-host-move-down")).click();
        await expect(page.locator(id("jump-host-connection-0"))).toContainText("Inner bastion");
        await expect(remove(page, 1)).toHaveAccessibleName("Remove Hop 2 (outer.example.com)");

        await remove(page, 1).click();
        await expect(page.locator(id("jump-host-card-1"))).toHaveCount(0);
        const toast = page.locator(testId("jump-host-removed-toast"));
        await expect(toast).toContainText("Hop 2 removed");
        await expect(toast).toContainText("outer.example.com");
        await scrollToTop(page, "jump-host-section");
        await restPointer(page);
        await CAPTURES.shoot(page, "removed-undo-toast", win, theme, EDITOR);

        await page.locator(testId("jump-host-removed-toast-undo")).click();
        await expect(remove(page, 1)).toHaveAccessibleName("Remove Hop 2 (outer.example.com)");
        await expect(page.locator(id("jump-host-card-title-1"))).toHaveText("Hop 2 (innermost)");
      });

      test("a refused Save marks the hop field it needs", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page);
        await page.locator(id("jump-host-host-0")).fill("");
        // Save is aria-disabled: a forced click is the user's click.
        await page.locator(id("connection-editor-save")).click({ force: true });
        await expect(page.locator(id("connection-editor-blocked"))).toContainText("hop 1 address");
        await expect(page.locator(id("jump-host-host-0"))).toHaveAttribute("aria-invalid", "true");
        await scrollToTop(page, "jump-host-card-0");
        await restPointer(page);
        await CAPTURES.shoot(page, "hop-field-error", win, theme, EDITOR);
      });
    });
  }
}
