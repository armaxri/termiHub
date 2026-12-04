/**
 * #5520 / #5521: the file browser header, rendered by the real path bar and
 * action row in a gallery (harness/file-browser-header.html) with long local,
 * long remote and deep Windows paths at the default and the minimum sidebar
 * width, in every built-in theme. Checks that nothing clips or overflows its
 * sidebar, that the leaf folder stays visible while the middle of a long path
 * folds into "…", that the full path stays the tooltip, and that the action
 * row stays one line; then screenshots each theme and the overflow menu.
 * #5833: the bar carries an in-place "Copy path" button. #6387: the bar is
 * always one line; a leaf wider than the bar on its own ends in an ellipsis
 * (it used to wrap) once the whole middle is folded.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { middleEllipsisProblems } from "./middleEllipsisAudit";
import { SCREENS } from "./surfaces";

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;

/** The one cell whose path fits its bar unfolded. */
const UNFOLDED = "short-local";
/** Cells with at most two segments: nothing to fold (#6387). */
const UNFOLDABLE = ["single-long-narrow", "drive-root-narrow"];
/** Cells whose leaf alone is wider than the bar: it ends in an ellipsis (#6387). */
const WIDE_LEAVES = [
  "long-leaf",
  "deep-long-leaf-narrow",
  "long-leaf-narrow",
  "single-long-narrow",
];

test.use({ viewport: { width: 1000, height: 900 } });

/** Per cell: what the header looks like, measured in the page. */
interface CellReport {
  id: string;
  path: string;
  title: string | null;
  collapsed: boolean;
  firstLabel: string;
  leafLabel: string;
  /** The leaf segment shows its whole name (not ellipsized or clamped). */
  leafWhole: boolean;
  /** Text lines the leaf segment takes. */
  leafLines: number;
  /** The in-place "Copy path" button is rendered inside the bar (#5833). */
  copyInBar: boolean;
  issues: string[];
}

test("the file browser header keeps long paths legible and its actions on one row", async ({
  page,
}, testInfo) => {
  for (const theme of THEMES) {
    await page.goto(`/tests/visual/harness/file-browser-header.html?theme=${theme}`);
    const gallery = page.locator("[data-testid=file-browser-header-gallery]");
    await gallery.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // Two frames: the ResizeObserver widths, then the measured layout.
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    );

    const cells: CellReport[] = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid^=fbg-cell-]")).map((cell) => {
        const issues: string[] = [];
        const sidebar = cell.querySelector<HTMLElement>(".fbg-sidebar")!;
        const toolbar = cell.querySelector<HTMLElement>(".file-browser__toolbar")!;
        const nav = cell.querySelector<HTMLElement>("[data-testid=file-browser-current-path]")!;
        const row = cell.querySelector<HTMLElement>("[data-testid=file-browser-actions]")!;
        const box = (el: Element) => el.getBoundingClientRect();
        const within = (inner: DOMRect, outer: DOMRect) =>
          inner.left >= outer.left - 1 && inner.right <= outer.right + 1;

        if (toolbar.scrollWidth > toolbar.clientWidth + 1) issues.push("header overflows");
        if (!within(box(toolbar), box(sidebar))) issues.push("header wider than the sidebar");
        const groups = Array.from(
          nav.querySelectorAll<HTMLElement>(":scope > .file-browser__crumb-group")
        );
        for (const g of groups) {
          if (!within(box(g), box(nav))) issues.push(`segment "${g.textContent}" is clipped`);
        }
        const buttons = Array.from(row.querySelectorAll<HTMLElement>(":scope > button"));
        for (const b of buttons) {
          if (!within(box(b), box(row))) {
            issues.push(`action "${b.getAttribute("aria-label")}" is clipped`);
          }
        }
        const tops = new Set(buttons.map((b) => Math.round(box(b).top)));
        if (tops.size > 1) issues.push("the action row wraps");
        const labels = groups.map((g) => (g.textContent ?? "").trim());
        const leaf = groups[groups.length - 1]?.querySelector("button");
        const bar = cell.querySelector<HTMLElement>(".file-browser__path-bar")!;
        const copy = bar.querySelector<HTMLElement>("[data-testid=file-browser-path-copy]");
        const lineHeight = leaf ? parseFloat(getComputedStyle(leaf).lineHeight) || 16 : 16;
        const leafText = leaf ? box(leaf).height - 4 : 0;
        return {
          id: cell.dataset.testid!.replace("fbg-cell-", ""),
          path: cell.dataset.path!,
          title: nav.getAttribute("title"),
          collapsed: nav.hasAttribute("data-collapsed"),
          firstLabel: labels[0] ?? "",
          leafLabel: labels[labels.length - 1] ?? "",
          leafWhole:
            !!leaf &&
            leaf.scrollWidth <= leaf.clientWidth + 1 &&
            leaf.scrollHeight <= leaf.clientHeight + 1,
          leafLines: Math.max(1, Math.round(leafText / lineHeight)),
          copyInBar: !!copy && within(box(copy), box(bar)) && box(copy).width > 2,
          issues,
        };
      })
    );

    expect(cells.length, `${theme}: every gallery cell rendered`).toBe(13);
    for (const c of cells) {
      const where = `${theme} / ${c.id}`;
      expect.soft(c.issues, where).toEqual([]);
      expect.soft(c.title, `${where}: the full path is the tooltip`).toBe(c.path);
      expect
        .soft(c.leafLabel, `${where}: the leaf folder stays visible`)
        .toBe(c.path.split("/").filter(Boolean).pop());
      expect
        .soft(c.leafWhole, `${where}: only a too-wide leaf is cut`)
        .toBe(!WIDE_LEAVES.includes(c.id));
      expect.soft(c.leafLines, `${where}: the leaf is one line`).toBe(1);
      expect.soft(c.copyInBar, `${where}: "Copy path" sits in the bar`).toBe(true);
      if (!UNFOLDABLE.includes(c.id)) {
        expect.soft(c.collapsed, `${where}: a long path folds its middle`).toBe(c.id !== UNFOLDED);
      }
    }
    const windows = cells.find((c) => c.id === "deep-windows");
    expect.soft(windows?.firstLabel, `${theme}: a Windows path keeps its drive`).toBe("C:");

    const file = join(SCREENS, "file-browser-header", `gallery-${theme}.png`);
    await gallery.screenshot({ path: file });
    await testInfo.attach(`file browser header (${theme})`, {
      path: file,
      contentType: "image/png",
    });

    // The narrow remote header's overflow menu: labelled entries, keyboard reachable.
    const narrow = page.locator("[data-testid=fbg-cell-narrow-remote]");
    await narrow.locator("[data-testid=file-browser-more-actions]").focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await menu.waitFor();
    const items = await menu.locator("[role^=menuitem]").allInnerTexts();
    expect
      .soft(items.length, `${theme}: the overflow menu lists the hidden actions`)
      .toBeGreaterThanOrEqual(5);
    for (const text of items) expect.soft(text.trim(), `${theme}: menu entry label`).not.toBe("");
    await expect(menu.locator("[role^=menuitem]").first()).toBeFocused();
    // #5832: the menu's first line names the folder it acts on (the cell's leaf).
    await expect
      .soft(menu.locator("[data-testid=file-browser-more-menu-folder]"), `${theme}: folder line`)
      .toHaveText("img");
    const menuFile = join(SCREENS, "file-browser-header", `overflow-menu-${theme}.png`);
    await page.screenshot({ path: menuFile });
    await testInfo.attach(`file browser overflow menu (${theme})`, {
      path: menuFile,
      contentType: "image/png",
    });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // #5540: no pencil button; the empty bar space opens the editor in place,
    // holding the full path at the bar's height, and Escape restores the crumbs.
    await expect(gallery.locator('button[aria-label="Edit path"]')).toHaveCount(0);
    const short = page.locator(`[data-testid=fbg-cell-${UNFOLDED}]`);
    const bar = short.locator(".file-browser__path-bar");
    const before = await bar.boundingBox();
    await short.locator("[data-testid=file-browser-path-edit]").click();
    const input = short.locator("[data-testid=file-browser-path-input]");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue((await short.getAttribute("data-path"))!);
    expect
      .soft((await bar.boundingBox())?.height, `${theme}: editor keeps the bar height`)
      .toBe(before?.height);
    await page.keyboard.press("Escape");
    await expect(short.locator("[data-testid=file-browser-current-path]")).toBeVisible();
  }
});

/** Per cell: the path bar's one-line geometry (#6387). */
interface LineReport {
  id: string;
  width: number;
  /** Rendered bar height vs the one-line control height it is sized to. */
  barHeight: number;
  lineHeight: number;
  /** Segments (and the copy button) whose right edge leaves the bar. */
  outside: string[];
  /** Segments whose text box is taller than one line (they wrapped). */
  wrapped: string[];
}

test("the path bar is always exactly one line, down to the minimum sidebar width", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/visual/harness/file-browser-header.html?theme=dark");
  const gallery = page.locator("[data-testid=file-browser-header-gallery]");
  await gallery.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );

  const cells: LineReport[] = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-testid^=fbg-cell-]")).map((cell) => {
      const bar = cell.querySelector<HTMLElement>(".file-browser__path-bar")!;
      const nav = bar.querySelector<HTMLElement>("[data-testid=file-browser-current-path]")!;
      const barBox = bar.getBoundingClientRect();
      const outside: string[] = [];
      const wrapped: string[] = [];
      const parts = [
        ...Array.from(nav.querySelectorAll<HTMLElement>(":scope > .file-browser__crumb-group")),
        ...Array.from(bar.querySelectorAll<HTMLElement>("[data-testid=file-browser-path-copy]")),
      ];
      for (const part of parts) {
        const b = part.getBoundingClientRect();
        const name = (part.textContent ?? "").trim() || part.getAttribute("aria-label") || "?";
        if (b.right > barBox.right + 0.5 || b.left < barBox.left - 0.5) outside.push(name);
      }
      for (const crumb of Array.from(
        nav.querySelectorAll<HTMLElement>(":scope .file-browser__crumb")
      )) {
        const style = getComputedStyle(crumb);
        const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
        const text =
          crumb.getBoundingClientRect().height -
          parseFloat(style.paddingTop) -
          parseFloat(style.paddingBottom);
        if (text > line * 1.5) wrapped.push((crumb.textContent ?? "").trim());
      }
      return {
        id: cell.dataset.testid!.replace("fbg-cell-", ""),
        width: cell.querySelector<HTMLElement>(".fbg-sidebar")!.getBoundingClientRect().width,
        barHeight: barBox.height,
        lineHeight: parseFloat(getComputedStyle(bar).minHeight),
        outside,
        wrapped,
      };
    })
  );

  expect(
    cells.some((c) => c.width <= 202),
    "a cell renders at the minimum width"
  ).toBe(true);
  for (const c of cells) {
    expect
      .soft(c.barHeight, `${c.id}: the path bar is one line`)
      .toBeLessThanOrEqual(c.lineHeight + 0.5);
    expect.soft(c.outside, `${c.id}: every segment ends inside the bar`).toEqual([]);
    expect.soft(c.wrapped, `${c.id}: no segment wraps`).toEqual([]);
  }

  // Sweep the #6387 path across every width from the minimum up: no width may
  // wrap or push a segment past the bar, including the ones where the leaf's
  // parent is kept middle-truncated.
  const sweep: string[] = await page.evaluate(async () => {
    const frames = () =>
      new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    const cell = document.querySelector<HTMLElement>(
      "[data-testid=fbg-cell-issue-windows-narrow]"
    )!;
    const sidebar = cell.querySelector<HTMLElement>(".fbg-sidebar")!;
    const bar = cell.querySelector<HTMLElement>(".file-browser__path-bar")!;
    const nav = bar.querySelector<HTMLElement>("[data-testid=file-browser-current-path]")!;
    const one = parseFloat(getComputedStyle(bar).minHeight);
    const bad: string[] = [];
    for (let w = 200; w <= 360; w++) {
      sidebar.style.width = `${w}px`;
      await frames();
      const barBox = bar.getBoundingClientRect();
      if (barBox.height > one + 0.5) bad.push(`${w}px: bar is ${barBox.height}px tall`);
      // The leaf is only cut once the middle is fully folded (#6387).
      const groups = nav.querySelectorAll<HTMLElement>(":scope > .file-browser__crumb-group");
      const leaf = groups[groups.length - 1]?.querySelector<HTMLElement>(".file-browser__crumb");
      if (leaf && leaf.scrollWidth > leaf.clientWidth + 1 && groups.length > 3) {
        bad.push(`${w}px: the leaf is cut while ${groups.length - 3} parent(s) still show`);
      }
      for (const g of Array.from(
        nav.querySelectorAll<HTMLElement>(":scope > .file-browser__crumb-group")
      )) {
        if (g.getBoundingClientRect().right > barBox.right + 0.5) {
          bad.push(`${w}px: "${(g.textContent ?? "").trim()}" ends past the bar`);
        }
      }
    }
    sidebar.style.width = "200px";
    await frames();
    return bad;
  });
  expect.soft(sweep, "the #6387 path stays one line at every width").toEqual([]);

  // #6405: wherever the leaf's parent is middle-truncated, its tail starts
  // right at the drawn "…", with no blank space between them.
  const gaps: string[] = [];
  let truncatedSeen = 0;
  for (let w = 200; w <= 360; w += 4) {
    await page.evaluate(async (width) => {
      const cell = document.querySelector<HTMLElement>(
        "[data-testid=fbg-cell-issue-windows-narrow]"
      )!;
      cell.querySelector<HTMLElement>(".fbg-sidebar")!.style.width = `${width}px`;
      // The collapse re-renders after the resize; let it and the gap close settle.
      for (let i = 0; i < 2; i++) {
        await new Promise<void>((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r()))
        );
        await new Promise((r) => setTimeout(r, 30));
      }
    }, w);
    truncatedSeen += await page.locator(".file-browser__crumb-tail").count();
    gaps.push(...(await page.evaluate(middleEllipsisProblems)).map((p) => `${w}px: ${p}`));
  }
  await page.evaluate(() => {
    document
      .querySelector<HTMLElement>("[data-testid=fbg-cell-issue-windows-narrow] .fbg-sidebar")!
      .style.removeProperty("width");
  });
  expect(truncatedSeen, "some width keeps a middle-truncated parent").toBeGreaterThan(0);
  expect.soft(gaps, "no gap after a path segment's ellipsis").toEqual([]);

  const file = join(SCREENS, "file-browser-header", "one-line-dark.png");
  await gallery.screenshot({ path: file });
  await testInfo.attach("path bar one line (dark)", { path: file, contentType: "image/png" });
});
