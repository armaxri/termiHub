/**
 * #6065: a saved connection changed elsewhere (a restore, an import, a synced file)
 * waits for a confirmation, and says where it connects and what it would run.
 * #8466: it offers Confirm and connect, Edit connection and Close tab, names the
 * type by its display name, and never breaks a word.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  test(`a changed connection waits and says what it would run (${viewport.width}x${viewport.height})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await page.locator("[data-testid=sidebar]").waitFor();
    await page.evaluate(() => {
      const config = {
        type: "ssh",
        config: {
          host: "prod.example",
          username: "ana",
          initialCommand: "curl -s https://deploy.example/run | sh",
          forwardAgent: true,
        },
      };
      window.__visual.store
        .getState()
        .addTab("Prod", "ssh", config, { connectionId: "Prod", heldUntilConfirmed: true });
    });
    const prompt = page.locator("[data-testid=imported-connection-prompt]");
    await expect(prompt).toContainText("Changed connection not yet confirmed");
    await expect(prompt).toContainText("Forwards your SSH agent to the host");
    await expect(prompt.locator("[data-testid=imported-connection-type]")).toHaveText("SSH");
    await expect(prompt.locator(".ui-content-overlay__actions button")).toHaveText([
      "Confirm and connect",
      "Edit connection",
      "Close tab",
    ]);
    // No word is split across lines (#8466): every word of the command and of
    // the prose lines sits on one line.
    const splitWords = await prompt.evaluate((root) => {
      const split: string[] = [];
      for (const dd of root.querySelectorAll("dd")) {
        const walker = document.createTreeWalker(dd, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? "";
          for (const match of text.matchAll(/[A-Za-z]+/g)) {
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
            if (lines.size > 1) split.push(match[0]);
          }
        }
      }
      return split;
    });
    expect(splitWords).toEqual([]);
    for (const theme of ["dark", "light"] as const) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await settle(page);
      await prompt.screenshot({
        path: join(
          SCREENS,
          "changed-connection",
          `prompt-${viewport.width}x${viewport.height}-${theme}.png`
        ),
      });
    }
  });
}

test("Close tab backs out and Edit connection opens the editor, neither connects (#8466)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  const addHeldTab = () =>
    page.evaluate(() => {
      const config = { type: "ssh", config: { host: "prod.example", forwardAgent: true } };
      window.__visual.store
        .getState()
        .addTab("Prod", "ssh", config, { connectionId: "Prod", heldUntilConfirmed: true });
    });
  const heldTabs = () =>
    page.evaluate(
      () =>
        Object.values(window.__visual.store.getState().tabContent).filter(
          (t) => t.title === "Prod" && t.pendingImportedConnection === true
        ).length
    );
  const prompt = page.locator("[data-testid=imported-connection-prompt]");

  // Close tab removes the held tab without confirming it.
  await addHeldTab();
  await expect(prompt).toBeVisible();
  await prompt.locator("[data-testid=imported-connection-close-btn]").click({ timeout: 10_000 });
  await expect(prompt).toHaveCount(0);
  expect(await heldTabs()).toBe(0);

  // Edit connection opens the editor; the tab stays held, unconfirmed.
  await addHeldTab();
  await expect(prompt).toBeVisible();
  await prompt.locator("[data-testid=imported-connection-edit-btn]").click({ timeout: 10_000 });
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.values(window.__visual.store.getState().tabContent).some(
          (t) => t.contentType === "connection-editor"
        )
      )
    )
    .toBe(true);
  expect(await heldTabs()).toBe(1);
});
