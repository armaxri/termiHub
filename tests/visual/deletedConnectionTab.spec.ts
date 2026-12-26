/**
 * #9020: the deleted-connection placeholder tab (#8957, #9001) and the
 * agent-error tab show their details in the shared details list of the
 * changed-connection prompt (#8466): left-aligned body text that never breaks
 * a word. The deleted connection's workspace note is a body line under it.
 * Shots land in `test-results/screens/deleted-connection/`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const LONG_NAME = "Production database replica in the datacenter";

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with "Release night" as the active workspace. */
async function boot(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = {
      populated: true,
      answers: {
        get_workspaces: [{ id: "ws-rn", name: "Release night", connectionCount: 2 }],
        get_active_workspace: { id: "ws-rn", name: "Release night", settings: {} },
      },
    };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
}

/** Open a placeholder tab carrying `meta`, as a launch or a restore does. */
async function openPlaceholder(page: Page, meta: Record<string, unknown>): Promise<void> {
  await page.evaluate((m) => {
    const store = window.__visual.store as unknown as {
      getState(): {
        addTab(title: string, type: string, config: unknown, opts: unknown): string;
        tabContent: Record<string, Record<string, unknown>>;
      };
      setState(patch: Record<string, unknown>): void;
    };
    const id = store
      .getState()
      .addTab("prod-db", "local", { type: "local", config: {} }, { contentType: "agent-error" });
    const tabContent = store.getState().tabContent;
    store.setState({
      tabContent: { ...tabContent, [id]: { ...tabContent[id], agentErrorMeta: m } },
    });
  }, meta);
}

/** The words of `root`'s details and note that wrap across two lines. */
async function splitWords(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const split: string[] = [];
    for (const box of el.querySelectorAll("dd, .agent-error-tab__note")) {
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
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
}

/** A value is left-aligned in body text, never right-aligned monospace. */
async function expectBodyTextValues(root: Locator): Promise<void> {
  const styles = await root.locator("dd").evaluateAll((dds) =>
    dds.map((dd) => {
      const s = getComputedStyle(dd);
      return { align: s.textAlign, wordBreak: s.wordBreak, mono: /mono/i.test(s.fontFamily) };
    })
  );
  expect(styles.length).toBeGreaterThan(0);
  for (const s of styles) {
    expect(s.align === "left" || s.align === "start").toBe(true);
    expect(s.wordBreak).not.toBe("break-all");
    expect(s.mono).toBe(false);
  }
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`a deleted connection's tab never breaks a word (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await boot(page);
    await openPlaceholder(page, {
      agentId: "",
      agentName: "",
      definitionId: "",
      definitionName: LONG_NAME,
      error:
        "The saved connection “Prod/old db” was deleted. This tab opens nothing until you pick another connection.",
      deletedConnection: { connectionRef: "Prod/old db" },
    });
    const tab = page.locator("[data-testid=deleted-connection-tab]");
    await expect(tab.locator("dl.ui-details")).toBeVisible();
    await expect(tab.locator(".ui-details__row dt")).toHaveText(["Connection", "Reason"]);
    await expect(tab.locator(".ui-details__row dd").first()).toHaveText(LONG_NAME);
    const note = tab.locator("[data-testid=deleted-connection-workspace-note]");
    await expect(note).toHaveText(
      "“Release night” keeps the deleted connection until you update it"
    );
    await expectBodyTextValues(tab);
    expect(await splitWords(tab)).toEqual([]);
    for (const theme of ["dark", "light"] as const) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await settle(page);
      await tab.screenshot({
        path: join(SCREENS, "deleted-connection", `tab-${size}-${theme}.png`),
      });
    }
  });

  test(`an unreachable agent's tab never breaks a word (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await boot(page);
    await openPlaceholder(page, {
      agentId: "agent-lab",
      agentName: "Build box in the basement lab",
      definitionId: "def-1",
      definitionName: LONG_NAME,
      error: "The agent host refused the connection after several attempts to reach it",
    });
    const tab = page.locator("[data-testid=agent-error-tab]");
    await expect(tab.locator("dl.ui-details")).toBeVisible();
    await expect(tab.locator(".ui-details__row dt")).toHaveText(["Agent", "Connection", "Reason"]);
    await expectBodyTextValues(tab);
    expect(await splitWords(tab)).toEqual([]);
    for (const theme of ["dark", "light"] as const) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await settle(page);
      await tab.screenshot({
        path: join(SCREENS, "deleted-connection", `agent-error-${size}-${theme}.png`),
      });
    }
  });
}
