/**
 * #5541: the transfer view's pane path bars, rendered by the real
 * `TransferPane` in a gallery (harness/transfer-pane-paths.html) with long
 * local, long remote and deep Windows paths at a comfortable and a narrow pane
 * width, in every built-in theme. Checks that the bar never overflows its pane,
 * that the current folder stays visible while the middle of a long path folds
 * into "…", that the full path stays the tooltip, and that clicking the
 * current folder opens an editor holding the full path at the bar's height
 * (#5540); then screenshots each theme.
 *
 * #6404: two root cells (`/`, `C:/`) hold a disabled Up. Every disabled ghost
 * button must read as unavailable, not pressed: flat (transparent background
 * and border), dimmed through the `--text-disabled` colour rather than element
 * opacity, and inert to the pointer.
 *
 * #8390: every pane's path bar ends in the sidebar's Copy path button.
 * #8389: the error cell draws the sidebar's error block (failure glyph,
 * reason, "Retry won't help…" hint, Retry, Close) and no stale rows.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { SCREENS } from "./surfaces";

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;

/** The one cell whose path fits its bar unfolded. */
const UNFOLDED = "short-local";

/** Root cells (#6404): their Up is disabled; the path-bar checks skip them. */
const ROOTS = ["root-remote", "root-windows"];

const TRANSPARENT = "rgba(0, 0, 0, 0)";

/** The computed look of one disabled ghost button. */
interface DisabledGhost {
  where: string;
  background: string;
  borders: string[];
  color: string;
  disabledColor: string;
  opacity: number;
  pointerEvents: string;
}

test.use({ viewport: { width: 1000, height: 900 } });

/** Per cell: what the pane's path bar looks like, measured in the page. */
interface CellReport {
  id: string;
  path: string;
  side: string;
  title: string | null;
  collapsed: boolean;
  firstLabel: string;
  leafLabel: string;
  leafWhole: boolean;
  issues: string[];
}

/**
 * The tooltip's text for a cell (#7186): the visual lane's Desktop Chrome user
 * agent is Windows, so a local drive path reads natively (`C:\Users\…`).
 * Remote and POSIX paths are shown verbatim.
 */
function nativePath(c: CellReport): string {
  return c.side === "local" && /^[A-Za-z]:\//.test(c.path) ? c.path.replaceAll("/", "\\") : c.path;
}

test("transfer panes keep long paths legible with the current folder visible", async ({
  page,
}, testInfo) => {
  // nativePath() and the drive menu (#7185) rely on the Windows user agent.
  expect(await page.evaluate(() => navigator.userAgent)).toContain("Windows");
  for (const theme of THEMES) {
    await page.goto(`/tests/visual/harness/transfer-pane-paths.html?theme=${theme}`);
    const gallery = page.locator("[data-testid=transfer-pane-paths-gallery]");
    await gallery.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // Two frames: the ResizeObserver widths, then the measured layout.
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    );

    const cells: CellReport[] = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid^=tpg-cell-]")).map((cell) => {
        const issues: string[] = [];
        const pane = cell.querySelector<HTMLElement>(".transfer-pane")!;
        const toolbar = cell.querySelector<HTMLElement>(".transfer-pane__toolbar")!;
        const nav = cell.querySelector<HTMLElement>("[data-testid$=-current-path]")!;
        const box = (el: Element) => el.getBoundingClientRect();
        const within = (inner: DOMRect, outer: DOMRect) =>
          inner.left >= outer.left - 1 && inner.right <= outer.right + 1;

        if (toolbar.scrollWidth > toolbar.clientWidth + 1) issues.push("toolbar overflows");
        if (!within(box(toolbar), box(pane))) issues.push("toolbar wider than the pane");
        const groups = Array.from(
          nav.querySelectorAll<HTMLElement>(":scope > .file-browser__crumb-group")
        );
        for (const g of groups) {
          if (!within(box(g), box(nav))) issues.push(`segment "${g.textContent}" is clipped`);
        }
        for (const b of Array.from(toolbar.querySelectorAll<HTMLElement>(":scope > button"))) {
          if (!within(box(b), box(toolbar))) {
            issues.push(`button "${b.getAttribute("aria-label")}" is clipped`);
          }
        }
        const labels = groups.map((g) => (g.textContent ?? "").trim());
        const leaf = groups[groups.length - 1]?.querySelector("button");
        return {
          id: cell.dataset.testid!.replace("tpg-cell-", ""),
          path: cell.dataset.path!,
          side: cell.dataset.side!,
          title: nav.getAttribute("data-path"),
          collapsed: nav.hasAttribute("data-collapsed"),
          firstLabel: labels[0] ?? "",
          leafLabel: labels[labels.length - 1] ?? "",
          leafWhole: !!leaf && leaf.scrollWidth <= leaf.clientWidth + 1,
          issues,
        };
      })
    );

    expect(cells.length, `${theme}: every gallery cell rendered`).toBe(10);
    for (const c of cells.filter((cell) => !ROOTS.includes(cell.id))) {
      const where = `${theme} / ${c.id}`;
      expect.soft(c.issues, where).toEqual([]);
      expect.soft(c.title, `${where}: the bar shows the full path`).toBe(nativePath(c));
      expect
        .soft(c.leafLabel, `${where}: the current folder stays visible`)
        .toBe(c.path.split("/").pop());
      expect.soft(c.leafWhole, `${where}: the current folder shows its whole name`).toBe(true);
      expect.soft(c.collapsed, `${where}: a long path folds its middle`).toBe(c.id !== UNFOLDED);
      if (c.id.includes("windows")) {
        expect.soft(c.firstLabel, `${where}: a Windows path keeps its drive`).toBe("C:");
      }
    }

    // #8390: each pane's path bar ends in the sidebar's Copy path button.
    for (const c of cells) {
      const copy = page.locator(`[data-testid=tpg-cell-${c.id}] [data-testid$=-path-copy]`);
      await expect.soft(copy, `${theme} / ${c.id}: Copy path at the bar's end`).toBeVisible();
    }

    // #8389: the failed pane shows the shared error block, not stale rows.
    const failed = page.locator("[data-testid=tpg-cell-error-remote]");
    const block = failed.locator("[data-testid=transfer-pane-remote-error]");
    await expect(block, `${theme}: the error block renders`).toBeVisible();
    await expect(block).toHaveClass(/file-browser__error/);
    await expect(block.locator("svg[data-icon=failure]")).toBeVisible();
    await expect(failed.locator("[data-testid=transfer-pane-remote-error-hint]")).toHaveText(
      "Retry won't help until the permissions allow it."
    );
    await expect(failed.locator("[data-testid=transfer-pane-remote-error-retry]")).toBeVisible();
    await expect(failed.locator("[data-testid=transfer-pane-remote-error-dismiss]")).toBeVisible();
    await expect(failed.locator("[data-testid^=transfer-pane-remote-row-]")).toHaveCount(0);

    // #6404: a disabled ghost button is flat and dimmed, never a raised box.
    for (const id of ROOTS) {
      const up = page.locator(`[data-testid=tpg-cell-${id}] [data-testid$=-up]`);
      await expect(up, `${theme} / ${id}: Up is disabled at a root`).toBeDisabled();
    }
    const ghosts: DisabledGhost[] = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".ui-btn--ghost[disabled]")).map((b) => {
        const cs = getComputedStyle(b);
        // Resolve the theme's --text-disabled to the same rgb() form.
        const probe = document.createElement("span");
        probe.style.color = "var(--text-disabled)";
        b.parentElement!.appendChild(probe);
        const disabledColor = getComputedStyle(probe).color;
        probe.remove();
        const cell = b.closest<HTMLElement>("[data-testid^=tpg-cell-]");
        return {
          where: `${cell?.dataset.testid ?? "?"} ${b.getAttribute("aria-label")}`,
          background: cs.backgroundColor,
          borders: [
            cs.borderTopColor,
            cs.borderRightColor,
            cs.borderBottomColor,
            cs.borderLeftColor,
          ],
          color: cs.color,
          disabledColor,
          opacity: Number(cs.opacity),
          pointerEvents: cs.pointerEvents,
        };
      })
    );
    expect(ghosts.length, `${theme}: the root cells render disabled ghosts`).toBeGreaterThan(0);
    for (const g of ghosts) {
      const where = `${theme} / ${g.where}`;
      expect.soft(g.background, `${where}: no raised background`).toBe(TRANSPARENT);
      expect.soft(g.borders, `${where}: no border`).toEqual(Array(4).fill(TRANSPARENT));
      expect.soft(g.color, `${where}: dimmed to --text-disabled`).toBe(g.disabledColor);
      expect.soft(g.opacity, `${where}: no stacked opacity`).toBe(1);
      expect.soft(g.pointerEvents, `${where}: no hover or click`).toBe("none");
    }

    const file = join(SCREENS, "transfer-pane-paths", `gallery-${theme}.png`);
    await gallery.screenshot({ path: file });
    await testInfo.attach(`transfer pane paths (${theme})`, {
      path: file,
      contentType: "image/png",
    });

    // Clicking the current folder edits the full path at the bar's height.
    const narrow = page.locator("[data-testid=tpg-cell-narrow-remote]");
    const bar = narrow.locator(".file-browser__path-bar");
    const before = await bar.boundingBox();
    await narrow.locator("[data-testid=transfer-pane-remote-crumb-img]").click();
    const input = narrow.locator("[data-testid=transfer-pane-remote-path-input]");
    await expect(input).toBeFocused();
    const narrowPath = await narrow.getAttribute("data-path");
    await expect(input).toHaveValue(narrowPath!);
    const after = await bar.boundingBox();
    expect.soft(after?.height, `${theme}: the editor keeps the bar's height`).toBe(before?.height);
    await page.keyboard.press("Escape");
    await expect(input).toHaveCount(0);
  }
});
