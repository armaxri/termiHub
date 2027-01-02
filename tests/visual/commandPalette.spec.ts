/**
 * The command palette and the shortcuts overlay say what a keyboard user needs
 * (#6478), in the rendered app at the minimum window and the usual one, in dark
 * and light:
 *
 * - the empty palette lists its parts under labels, connections first and the
 *   long command and service lists last (#6676);
 * - a command that can do nothing here says why on its row, in readable text,
 *   not italic, and the row's reason stays inside the dialog; one with a known
 *   fix says "Enter: open settings" on its row, and Enter goes there (#10258);
 * - on a fresh profile the empty palette leads with "Get started" (New
 *   connection… first) and lists no command that cannot run (#8535);
 * - a search finds settings, ranked in with the rest by how well they match
 *   (#8536), and a search that finds nothing names what was typed and offers to search Settings
 *   for it (#6675); a miss that reads as a host offers a new connection to it
 *   first, and that opens the connection editor with the host filled in (#6685);
 * - the shortcuts overlay lists "Show keyboard shortcuts" once, with both keys,
 *   and a key that is not set reads "Not set" as plain text, not as a key cap;
 *   with no search only actions with a key show, plus a count line (#9775);
 * - it finds a shortcut by its key as typed, names a search that finds nothing
 *   and offers to clear it, and says nothing under actions that work
 *   everywhere (#6905);
 * - a remote agent is found by its name with its state and what Enter does,
 *   a connection saved on it names the agent, and "New remote agent…" is a
 *   command (#8516); the empty list shows one row per agent, and its actions,
 *   found by its name, lead with that name (#8737);
 * - the list grows with the window and says how many rows are cut off below
 *   ("12 more below"); the search field is the shared one, and a search that
 *   finds nothing ends with "Clear search" (#9474);
 * - a service is one row, like a connection: Enter runs its lead step and
 *   Alt+Enter lists its other actions (#10108).
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { parkPointer } from "./parkPointer";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const PALETTE = "[data-testid=command-palette]";
const OVERLAY = "[data-testid=shortcuts-overlay]";
const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot the seeded app in `theme`, with more of the scenario when given. */
async function boot(page: Page, theme: string, extra: Record<string, unknown> = {}): Promise<void> {
  await page.addInitScript((more) => {
    window.__VISUAL_SCENARIO__ = { populated: true, ...more };
  }, extra);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

/** Open a dialog through its store action. */
async function openWith(page: Page, action: string): Promise<void> {
  await page.evaluate((name) => {
    const state = window.__visual.store.getState() as unknown as Record<
      string,
      (open: boolean) => void
    >;
    state[name](true);
  }, action);
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of ["dark", "light"]) {
    test.describe(`command palette at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shoot(page: Page, name: string): Promise<void> {
        await settle(page);
        const path = join(SCREENS, "command-palette", `${name}--${size}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach(`${name} (${size}, ${theme})`, { path, contentType: "image/png" });
      }

      async function audit(page: Page, root: string, name: string): Promise<void> {
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, name).toEqual([]);
      }

      test("the empty list in labelled parts", async ({ page }) => {
        await boot(page, theme);
        await openWith(page, "setCommandPaletteOpen");
        await page.locator(id("command-palette-input")).waitFor();
        await expect(page.locator(id("command-palette-section-commands"))).toHaveText("Commands");
        await expect(page.locator(id("command-palette-section-connections"))).toHaveText(
          "Connections"
        );
        // Connections come before the command list (#6676).
        await expect(page.locator(".command-palette__section-label").first()).toHaveText(
          "Connections"
        );
        // One row per remote agent, its own; its actions wait for a search (#8737).
        await expect(page.locator(id("command-palette-item-agent:agent-lab"))).toBeVisible();
        await expect(page.locator(id("command-palette-item-agent:agent-edge"))).toHaveCount(1);
        // No agent's action row: New shell session, Disconnect and Edit wait for a search.
        await expect(
          page.locator(
            '[data-testid^="command-palette-item-command:"][data-testid*="-agent-agent-"]'
          )
        ).toHaveCount(0);
        // A connection's type by its name, never its id (#8737).
        await expect(
          page.locator(`${PALETTE} .command-palette__type`, { hasText: /^(ssh|local)$/ })
        ).toHaveCount(0);
        // The list says what is cut off below its edge (#9474): the populated
        // profile's empty list holds more rows than fit, at either size.
        await expect(page.locator(id("command-palette-more-below"))).toHaveText(/^\d+ more below$/);
        // The shared search field, with its glyph (#9474).
        await expect(page.locator(`${PALETTE} .ui-search-input`)).toHaveCount(1);
        await audit(page, PALETTE, "empty");
        await shoot(page, "empty");
      });

      test("a fresh profile's empty list leads with Get started", async ({ page }) => {
        await boot(page, theme, { populated: false });
        await openWith(page, "setCommandPaletteOpen");
        await page.locator(id("command-palette-input")).waitFor();
        await expect(page.locator(".command-palette__section-label").first()).toHaveText(
          "Get started"
        );
        const first = page.locator('[role="option"]').first();
        await expect(first).toHaveAttribute(
          "data-testid",
          "command-palette-item-command:new-connection"
        );
        await expect(first).toBeInViewport();
        // Quick connect… right after New connection… (#10100).
        await expect(page.locator('[role="option"]').nth(1)).toHaveAttribute(
          "data-testid",
          "command-palette-item-command:quick-connect"
        );
        await expect(
          page.locator(id("command-palette-item-command:import-from-tool"))
        ).toBeVisible();
        await expect(page.locator(id("command-palette-item-command:restore-backup"))).toBeVisible();
        // Only what can run (#8535): a search finds the rest, with its reason.
        await expect(page.locator('[role="option"][aria-disabled="true"]')).toHaveCount(0);
        await audit(page, PALETTE, "fresh-empty");
        await shoot(page, "fresh-empty");

        // Top-anchored (#8733): narrowing the list never moves the search field.
        const input = page.locator(id("command-palette-input"));
        const emptyY = (await input.boundingBox())!.y;
        for (const query of ["new", "new connection", "zzzz-nothing"]) {
          await input.fill(query);
          await settle(page);
          expect.soft((await input.boundingBox())!.y, query).toBe(emptyY);
        }
      });

      test("a command that cannot run says why on its row", async ({ page }) => {
        await boot(page, theme);
        await openWith(page, "setCommandPaletteOpen");
        const input = page.locator(id("command-palette-input"));
        await input.waitFor();
        await settle(page);
        const emptyY = (await input.boundingBox())!.y;
        // Going to a command needs a shell that sends command marks; the seeded app has none.
        await input.fill("go to previous command");
        const row = page.locator(id("command-palette-item-command:jump-prev-prompt"));
        // Drawn as off; not announced as dimmed, since Enter runs its way on (#10258).
        await expect(row).toHaveClass(/command-palette__item--disabled/);
        await expect(row).not.toHaveAttribute("aria-disabled", /.*/);
        // The search field stays where it was before typing (#8733).
        await settle(page);
        expect.soft((await input.boundingBox())!.y, "search field moved").toBe(emptyY);
        // The highlight never starts on a row that cannot run while one that
        // can is listed (#8733); Home reaches the disabled row.
        const runnable = page.locator('[role="option"]:not(.command-palette__item--disabled)');
        if ((await runnable.count()) > 0) {
          await expect(page.locator('[role="option"][aria-selected="true"]')).not.toHaveClass(
            /command-palette__item--disabled/
          );
        }
        await input.press("Home");
        await expect(row).toHaveAttribute("aria-selected", "true");
        const reason = page.locator(id("command-palette-reason-command:jump-prev-prompt"));
        await expect(reason).toBeVisible();
        // The shared blocked mark, as every row that cannot run (#9091).
        await expect(reason).toHaveText(/^Blocked · \S/);
        // The terminal menu's words, naming the fix (#10102).
        await expect(reason).toContainText("This shell sends no command marks.");
        await expect(reason).toContainText("in Settings ▸ Terminal.");
        // Said to a screen reader as well.
        await expect(page.locator(id("command-palette-unavailable"))).toContainText(
          "Go to previous command:"
        );
        // Not italic, and the reason sits inside the row and the dialog.
        expect(await row.evaluate((el) => getComputedStyle(el).fontStyle)).toBe("normal");
        const rowBox = (await row.boundingBox())!;
        const reasonBox = (await reason.boundingBox())!;
        expect.soft(reasonBox.x + reasonBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
        const clipped = await reason.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
        expect.soft(clipped, "the reason is cut").toBe(false);
        // The way on is seen without hovering, whole, inside the row (#10258).
        const wayOn = page.locator(id("command-palette-way-on-command:jump-prev-prompt"));
        await expect(wayOn).toBeVisible();
        await expect(wayOn).toHaveText("Enter: open settings");
        const wayOnBox = (await wayOn.boundingBox())!;
        expect.soft(wayOnBox.x + wayOnBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
        expect
          .soft(await wayOn.evaluate((el) => el.scrollWidth > el.clientWidth + 1), "hint cut")
          .toBe(false);
        await expect(page.locator(id("command-palette-unavailable"))).toContainText(
          "Enter: open settings"
        );
        await audit(page, PALETTE, "disabled");
        await shoot(page, "disabled-reason");
        // The row cuts a long reason; the fix is read in full on hover and by a
        // screen reader (#10102, #8737).
        const fix =
          "Turn on the shell hook for this connection, or for new sessions in Settings ▸ Terminal.";
        await expect(page.locator(id("command-palette-unavailable"))).toContainText(fix);
        // The first pointer contact arms the tooltip; it opens on the next move.
        const reasonBox2 = (await reason.boundingBox())!;
        const midY = reasonBox2.y + reasonBox2.height / 2;
        await page.mouse.move(reasonBox2.x + reasonBox2.width - 24, midY);
        await page.mouse.move(reasonBox2.x + reasonBox2.width - 20, midY);
        await expect(page.getByRole("tooltip")).toContainText(fix);
        await settle(page);
        await shoot(page, "disabled-reason-hover");
        // Enter runs the way on: Settings ▸ Terminal, at the shell-hook
        // default, with no saved connection to open (#10258).
        await input.press("Enter");
        await expect(page.locator(PALETTE)).toHaveCount(0);
        const hook = page.locator('[data-settings-anchor="setting-defaultShellIntegration"]');
        await expect(hook).toBeInViewport();
        await shoot(page, "disabled-reason-way-on");
      });

      test("a command that opens the browser carries the shared mark", async ({ page }) => {
        await boot(page, theme);
        await openWith(page, "setCommandPaletteOpen");
        const input = page.locator(id("command-palette-input"));
        // #9137: the one marker Buttons and menu rows draw (#9112), after the name.
        for (const [query, key] of [
          ["documentation", "command:documentation"],
          ["release notes", "command:release-notes"],
        ] as const) {
          await input.fill(query);
          const row = page.locator(id(`command-palette-item-${key}`));
          await expect(row.locator(id("external-mark"))).toHaveCount(1);
          await expect(row).toContainText("(opens in browser)");
        }
        await audit(page, PALETTE, "opens-browser");
        await shoot(page, "opens-browser");
      });

      test("a search ranks settings in and a miss offers a real way on", async ({ page }) => {
        await boot(page, theme);
        await openWith(page, "setCommandPaletteOpen");
        const input = page.locator(id("command-palette-input"));
        await input.fill("scrollback");
        await expect(
          page.locator(id("command-palette-item-setting:scrollbackBuffer"))
        ).toBeVisible();
        // The Theme setting beats commands that only hold t-h-e-m-e scattered (#8536).
        await input.fill("theme");
        await expect(page.locator('[role="option"]').first()).toHaveAttribute(
          "data-testid",
          "command-palette-item-setting:theme"
        );
        await input.fill("scrollback");
        await audit(page, PALETTE, "settings");
        await shoot(page, "settings");

        await input.fill("zzzz-nothing");
        const empty = page.locator(id("command-palette-empty"));
        await expect(empty).toContainText("No results match “zzzz-nothing”.");
        await expect(empty).not.toContainText("Open this list any time");
        // No Settings search that would find nothing too (#9223): a real way on.
        await expect(empty).toContainText("Try fewer or other words.");
        await expect(page.locator(id("command-palette-search-settings"))).toHaveCount(0);
        await expect(page.locator(id("command-palette-host-connect"))).toHaveCount(0);
        await expect(page.locator(id("command-palette-blank-connection"))).toHaveText(
          "New connection…"
        );
        // Clear search last and quiet, as the shortcuts overlay's (#9474).
        await expect(empty.locator("button").last()).toHaveText("Clear search");
        await audit(page, PALETTE, "no-match");
        await shoot(page, "no-match");

        // A shortcut's name no command carries: Settings finds it, so it is offered.
        await input.fill("Command palette");
        await expect(page.locator(id("command-palette-search-settings"))).toHaveText(
          "Search settings for “Command palette”"
        );
        await audit(page, PALETTE, "no-match-settings");
        await shoot(page, "no-match-settings");
      });

      test("every row joins its target and its kind the same way", async ({ page }) => {
        // #8083: "Run in zsh  Automation" read as one phrase; every row with
        // both now has the same " · " between them, kept when the target is cut.
        await boot(page, theme);
        await openWith(page, "setCommandPaletteOpen");
        const input = page.locator(id("command-palette-input"));
        for (const [query, row, kind] of [
          ["deploy staging", "command-palette-item-automation:m-1", "Automation"],
          ["scrollback", "command-palette-item-setting:scrollbackBuffer", "Setting"],
        ] as const) {
          await input.fill(query);
          const item = page.locator(id(row));
          await expect(item).toBeVisible();
          const joint = item.locator(".command-palette__joint");
          await expect(joint).toBeVisible();
          await expect(joint).toContainText("·");
          await expect(item.locator(".command-palette__type")).toHaveText(kind);
          // The joint sits between the target and the kind, never under either.
          const target = (await item.locator(".command-palette__target").boundingBox())!;
          const jointBox = (await joint.boundingBox())!;
          const kindBox = (await item.locator(".command-palette__type").boundingBox())!;
          expect.soft(jointBox.x).toBeGreaterThanOrEqual(target.x + target.width - 1);
          expect.soft(kindBox.x).toBeGreaterThanOrEqual(jointBox.x + jointBox.width - 1);
          await audit(page, PALETTE, `joint-${kind}`);
          await shoot(page, `row-joint-${kind.toLowerCase()}`);
        }
      });

      test("a service is one row; Alt+Enter lists its other actions", async ({ page }) => {
        // #10108: a service was listed up to three times with the same name.
        // Now it has one row, like a connection: Enter runs its lead step and
        // Alt+Enter lists the rest.
        await boot(page, theme);
        await openWith(page, "setCommandPaletteOpen");
        await page.locator(id("command-palette-input")).fill("release artifacts");
        const rows = page.locator(
          '[data-testid^="command-palette-item-"][data-testid$="-service-srv-http"]'
        );
        await expect(rows).toHaveCount(1);
        const row = page.locator(id("command-palette-item-command:stop-service-srv-http"));
        await expect(row).toHaveAttribute("aria-selected", "true");
        await expect(
          page.locator(id("command-palette-another-command:stop-service-srv-http"))
        ).toContainText("more actions");
        await parkPointer(page);
        await audit(page, PALETTE, "service-one-row");
        await shoot(page, "service-one-row");

        await page.keyboard.press("Alt+Enter");
        await expect(page.locator(id("command-palette-picker"))).toContainText("Service actions");
        await expect(
          page.locator(id("command-palette-item-command:edit-service-srv-http"))
        ).toBeVisible();
        await expect(rows).toHaveCount(3);
        await parkPointer(page);
        await audit(page, PALETTE, "service-actions");
        await shoot(page, "service-actions");
      });

      test("remote agents and what is saved on them are found by name", async ({ page }) => {
        // #8516: typing an agent's name found only unrelated settings.
        await boot(page, theme, {
          agentDefinitions: {
            "agent-lab": [
              {
                id: "def-bench",
                name: "Bench board",
                sessionType: "serial",
                config: {},
                persistent: false,
                folderId: null,
              },
            ],
          },
        });
        await openWith(page, "setCommandPaletteOpen");
        const input = page.locator(id("command-palette-input"));
        await input.fill("edge gateway");
        const edge = page.locator(id("command-palette-item-agent:agent-edge"));
        await expect(edge).toBeVisible();
        await expect(edge.locator(".command-palette__target")).toHaveText("Offline · Connect");
        await expect(edge.locator(".command-palette__type")).toHaveText("Remote agent");
        await audit(page, PALETTE, "agent");
        await shoot(page, "agent");

        await input.fill("bench board");
        const saved = page.locator(id("command-palette-item-agent-connection:agent-lab:def-bench"));
        await expect(saved).toBeVisible();
        await expect(saved.locator(".command-palette__target")).toHaveText(
          /^On Raspberry Pi in the lab/
        );
        await audit(page, PALETTE, "agent-connection");
        await shoot(page, "agent-connection");

        // Its actions lead with its name and say what they do at the end (#8737).
        await input.fill("raspberry pi");
        const disconnect = page.locator(
          id("command-palette-item-command:disconnect-agent-agent-lab")
        );
        await expect(disconnect).toBeVisible();
        await expect(disconnect.locator(".command-palette__label")).toHaveText(
          "Raspberry Pi in the lab behind the office firewall"
        );
        await expect(disconnect.locator(".command-palette__target")).toHaveText("Disconnect");
        // Its description is no reason: not drawn on the row, so the name is
        // cut no shorter than its siblings' (#9091).
        await expect(disconnect.locator(".command-palette__reason")).toHaveCount(0);
        const labelWidth = async (key: string) =>
          (await page
            .locator(`${id(`command-palette-item-${key}`)} .command-palette__label`)
            .boundingBox())!.width;
        expect
          .soft(await labelWidth("command:disconnect-agent-agent-lab"))
          .toBeGreaterThanOrEqual((await labelWidth("agent:agent-lab")) - 1);
        await audit(page, PALETTE, "agent-actions");
        await shoot(page, "agent-actions");

        await input.fill("new remote agent");
        await expect(
          page.locator(id("command-palette-item-command:new-remote-agent"))
        ).toContainText("New remote agent…");
      });

      test("a miss that reads as a host offers Connect, then Save", async ({ page }) => {
        await boot(page, theme);
        await openWith(page, "setCommandPaletteOpen");
        await page.locator(id("command-palette-input")).fill("db01.example.com");
        const empty = page.locator(id("command-palette-empty"));
        // The Connections search's two buttons, Connect first (#10100).
        await expect(empty.locator("button").first()).toHaveAttribute(
          "data-testid",
          "command-palette-host-connect"
        );
        await expect(page.locator(id("command-palette-host-connect"))).toHaveText(
          "Connect to db01.example.com"
        );
        await expect(empty).toContainText("Not saved yet. Connect once, or save it.");
        await expect(empty).not.toContainText("Try fewer or other words.");
        const offer = page.locator(id("command-palette-host-save"));
        await expect(offer).toHaveText("Save as new connection…");
        // Settings would find nothing for a host either (#9223).
        await expect(page.locator(id("command-palette-search-settings"))).toHaveCount(0);
        await audit(page, PALETTE, "no-match-host");
        await shoot(page, "no-match-host");

        await offer.click();
        await expect(page.locator(PALETTE)).toHaveCount(0);
        // The seeded SSH type draws no host field here; the editor names the new
        // connection after its target, so the prefilled host shows there.
        await expect(
          page.locator(
            `.connection-editor:not([style*="display: none"]) ${id("connection-editor-name-input")}`
          )
        ).toHaveAttribute("placeholder", "db01.example.com");
      });

      test("the shortcuts overlay lists an action once and keys not set as text", async ({
        page,
      }) => {
        await boot(page, theme);
        await openWith(page, "setShortcutsOverlayOpen");
        await page.locator(OVERLAY).waitFor();
        await expect(page.locator(id("shortcut-row-show-shortcuts"))).toHaveCount(1);
        await expect(page.locator(id("shortcut-row-show-shortcuts-outside-terminal"))).toHaveCount(
          0
        );
        await expect(page.locator(id("shortcut-row-show-shortcuts")).locator("kbd")).toHaveCount(2);
        // Only actions with a key, then one line counting the rest (#9775).
        await expect(page.locator(id("shortcut-row-show-services"))).toHaveCount(0);
        await expect(page.locator(".unset-shortcut")).toHaveCount(0);
        await expect(page.locator(id("shortcuts-overlay-unset-note"))).toHaveText(
          /^\d+ actions have no key\. Set one in Settings ▸ Keyboard$/
        );
        // A row that works everywhere carries no scope hint (#6905).
        await expect(
          page.locator(id("shortcut-row-show-shortcuts")).locator(".shortcut-row__scope")
        ).toHaveCount(0);
        await expect(page.locator(OVERLAY)).not.toContainText("Everywhere");
        await audit(page, OVERLAY, "shortcuts");
        await shoot(page, "shortcuts");

        // A name search still finds an action with no key, as plain text.
        await page
          .locator(`${OVERLAY} input${id("shortcuts-overlay-search")}`)
          .fill("show services");
        const unset = page.locator(id("shortcut-row-show-services"));
        await expect(unset.locator("kbd")).toHaveCount(0);
        await expect(unset.locator(".unset-shortcut")).toHaveText("Not set");
        await audit(page, OVERLAY, "shortcuts-unset-search");
        await shoot(page, "shortcuts-unset-search");
      });

      test("the shortcuts overlay finds a key and says when nothing matches", async ({ page }) => {
        await boot(page, theme);
        await openWith(page, "setShortcutsOverlayOpen");
        await page.locator(OVERLAY).waitFor();
        const input = page.locator(`${OVERLAY} input${id("shortcuts-overlay-search")}`);
        // The key as typed, not as the overlay writes it (#6905).
        await input.fill("ctrl shift w");
        await expect(page.locator(id("shortcuts-overlay-empty"))).toHaveCount(0);
        // Desktop Chrome reports Windows, where Close tab is Ctrl+Shift+W.
        await expect(page.locator(id("shortcut-row-close-tab"))).toBeVisible();
        await audit(page, OVERLAY, "shortcuts-key-search");
        await shoot(page, "shortcuts-key-search");

        await input.fill("zzzz-nothing");
        const empty = page.locator(id("shortcuts-overlay-empty"));
        await expect(empty).toContainText("No shortcuts match “zzzz-nothing”.");
        await expect(page.locator(id("shortcuts-overlay-clear-search"))).toHaveText("Clear search");
        await audit(page, OVERLAY, "shortcuts-no-match");
        await shoot(page, "shortcuts-no-match");

        await page.locator(id("shortcuts-overlay-clear-search")).click();
        await expect(empty).toHaveCount(0);
        await expect(input).toHaveValue("");
        await expect(input).toBeFocused();
      });
    });
  }
}
