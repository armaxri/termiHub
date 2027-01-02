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
 * (it used to wrap) once the whole middle is folded. #6396 / #6698: a cut leaf
 * keeps the root and the "…" beside it, is middle-truncated so its end shows and
 * carries the full path as its tooltip; the "…" has a real hit area and hover
 * background; the root marker (drive icon or "C:") is one colour and weight;
 * Up is disabled and dimmed at a drive root. #7247: a cut segment too narrow
 * for its first character and "…" draws "…" alone, never a bare stub. #8119:
 * a leaf that fits the bar on its own is never cut: the root and then the "…"
 * give way first.
 */

import { join } from "node:path";

import { expect, test } from "./visualTest";

import { parkPointer } from "./parkPointer";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import { SCREENS } from "./surfaces";

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;

/** The one cell whose path fits its bar unfolded. */
const UNFOLDED = "short-local";
/**
 * Where the #7247 lone-"…" sweep starts: under the minimum sidebar width, where
 * a too-wide leaf has room for little more than its tail (#8119 keeps a leaf
 * that fits the bar whole from the minimum up).
 */
const NARROWEST_7247 = 150;
/** The sidebar's resize minimum (the gallery's narrow cells). */
const MIN_SIDEBAR = 200;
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
  /** Visible segment labels ("…" for the fold), in order. */
  labels: string[];
  /** The leaf segment's tooltip text (set only when it is cut, #6396, #9874). */
  leafTitle: string | null;
  /** The leaf's last characters are fully visible inside the bar (#6396). */
  leafEndVisible: boolean;
  /** The "…" segment's box and its distance to the separators around it (#6396). */
  fold: { width: number; height: number; gapBefore: number; gapAfter: number } | null;
  /** Computed colour and weight of the root marker (drive icon or "C:" text, #6396). */
  root: { color: string; weight: string } | null;
  /** Up: disabled, and its computed background, colour and opacity (#6396, #6404). */
  up: { disabled: boolean; background: string; color: string; opacity: number };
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
        const head = leaf?.querySelector<HTMLElement>(".file-browser__crumb-head");
        const tail = leaf?.querySelector<HTMLElement>(".file-browser__crumb-tail");
        const foldBtn = nav.querySelector<HTMLElement>("[data-testid=file-browser-crumb-overflow]");
        let fold: CellReport["fold"] = null;
        if (foldBtn) {
          const fb = box(foldBtn);
          // The chevron glyph itself, not its padded icon box.
          const seps = Array.from(
            nav.querySelectorAll(":scope > * > .file-browser__crumb-sep")
          ).map((sep) => sep.querySelector("path") ?? sep);
          const before = seps.map(box).filter((b) => b.right <= fb.left + 0.5);
          const after = seps.map(box).filter((b) => b.left >= fb.right - 0.5);
          fold = {
            width: fb.width,
            height: fb.height,
            gapBefore: before.length ? fb.left - before[before.length - 1].right : 99,
            gapAfter: after.length ? after[0].left - fb.right : 99,
          };
        }
        const rootCrumb = groups[0]?.querySelector<HTMLElement>(".file-browser__crumb--root");
        const rootMark = rootCrumb?.querySelector("svg") ?? rootCrumb;
        const upBtn = row.querySelector<HTMLButtonElement>("[data-testid=file-browser-up]")!;
        const upStyle = getComputedStyle(upBtn);
        const leafText = leaf ? box(leaf).height - 4 : 0;
        return {
          id: cell.dataset.testid!.replace("fbg-cell-", ""),
          path: cell.dataset.path!,
          title: nav.getAttribute("data-path"),
          collapsed: nav.hasAttribute("data-collapsed"),
          firstLabel: labels[0] ?? "",
          leafLabel: labels[labels.length - 1] ?? "",
          leafWhole:
            !!leaf &&
            leaf.scrollWidth <= leaf.clientWidth + 1 &&
            leaf.scrollHeight <= leaf.clientHeight + 1 &&
            (!head || head.scrollWidth <= head.clientWidth + 1),
          leafLines: Math.max(1, Math.round(leafText / lineHeight)),
          copyInBar: !!copy && within(box(copy), box(bar)) && box(copy).width > 2,
          labels,
          leafTitle: leaf?.getAttribute("data-tooltip") ?? null,
          leafEndVisible:
            !!leaf &&
            (tail
              ? within(box(tail), box(nav)) && box(tail).width > 2
              : leaf.scrollWidth <= leaf.clientWidth + 1),
          fold,
          root: rootMark
            ? {
                color: getComputedStyle(rootMark).color,
                weight: getComputedStyle(rootCrumb!).fontWeight,
              }
            : null,
          up: {
            disabled: upBtn.disabled,
            background: upStyle.backgroundColor,
            color: upStyle.color,
            opacity: parseFloat(upStyle.opacity),
          },
          issues,
        };
      })
    );

    expect(cells.length, `${theme}: every gallery cell rendered`).toBe(14);
    for (const c of cells) {
      const where = `${theme} / ${c.id}`;
      expect.soft(c.issues, where).toEqual([]);
      expect.soft(c.title, `${where}: the bar shows the full path`).toBe(c.path);
      expect
        .soft(c.leafLabel, `${where}: the leaf folder stays visible`)
        .toBe(c.path.split("/").filter(Boolean).pop());
      expect
        .soft(c.leafWhole, `${where}: only a too-wide leaf is cut`)
        .toBe(!WIDE_LEAVES.includes(c.id));
      if (!c.leafWhole) {
        // Any cut leaf shows its end and carries the full path (#6396).
        expect.soft(c.leafTitle, `${where}: a cut leaf's tooltip is the path`).toBe(c.path);
        expect.soft(c.leafEndVisible, `${where}: a cut leaf's end stays visible`).toBe(true);
      }
      expect.soft(c.leafLines, `${where}: the leaf is one line`).toBe(1);
      expect.soft(c.copyInBar, `${where}: "Copy path" sits in the bar`).toBe(true);
      if (!UNFOLDABLE.includes(c.id)) {
        expect.soft(c.collapsed, `${where}: a long path folds its middle`).toBe(c.id !== UNFOLDED);
      }
    }
    const windows = cells.find((c) => c.id === "deep-windows");
    expect.soft(windows?.firstLabel, `${theme}: a Windows path keeps its drive`).toBe("C:");
    // The #6387 path keeps its leaf whole at the minimum width (#8119): the
    // drive gives way before the leaf would be cut (whether it has to depends
    // on the platform's font metrics).
    expect
      .soft(
        cells.find((c) => c.id === "issue-windows-narrow")?.labels.slice(-2),
        `${theme}: #6387 path`
      )
      .toEqual(["…", "pcsremoteserver"]);

    // #6396 / #6698: a cut leaf keeps the root and the "…" beside it (the "…" is
    // the in-place way back to the folded ancestors), shows its end and its path.
    // With nothing to fold, the root alone stays beside it.
    for (const c of cells.filter((c) => WIDE_LEAVES.includes(c.id))) {
      const where = `${theme} / ${c.id}`;
      const expected = UNFOLDABLE.includes(c.id)
        ? [c.firstLabel, c.leafLabel]
        : [c.firstLabel, "…", c.leafLabel];
      expect.soft(c.labels, `${where}: root, "…" and cut leaf only`).toEqual(expected);
      expect.soft(c.firstLabel, `${where}: the root stays beside a cut leaf`).not.toBe("…");
      expect.soft(c.leafTitle, `${where}: the cut leaf's tooltip is the full path`).toBe(c.path);
      expect.soft(c.leafEndVisible, `${where}: the cut leaf's end stays visible`).toBe(true);
    }
    // Cut segments split like every middle-truncated label (#6388).
    expect.soft(await page.evaluate(middleEllipsisProblems), theme).toEqual([]);
    // #6396: the "…" is a control with a hit area, clear of the separators.
    const folded = cells.filter((c) => c.fold);
    expect(folded.length, `${theme}: some cells fold`).toBeGreaterThan(3);
    for (const c of folded) {
      const where = `${theme} / ${c.id}`;
      expect.soft(c.fold!.width, `${where}: "…" hit width`).toBeGreaterThanOrEqual(18);
      expect.soft(c.fold!.height, `${where}: "…" hit height`).toBeGreaterThanOrEqual(20);
      expect.soft(c.fold!.gapBefore, `${where}: "…" clear of "›" before`).toBeGreaterThanOrEqual(3);
      expect.soft(c.fold!.gapAfter, `${where}: "…" clear of "›" after`).toBeGreaterThanOrEqual(3);
    }
    // #6396: the drive icon and a "C:" label are one colour and weight.
    const posixRoot = cells.find((c) => c.id === "long-local")?.root;
    const driveRoot = windows?.root;
    expect.soft(driveRoot?.color, `${theme}: root marker colour`).toBe(posixRoot?.color);
    expect.soft(driveRoot?.weight, `${theme}: root marker weight`).toBe(posixRoot?.weight);
    // #6396: Up is disabled and visibly dimmed at a drive root, with no raised box.
    const driveTop = cells.find((c) => c.id === "drive-root-narrow")!;
    const enabledUp = cells.find((c) => c.id === "short-local")!.up;
    expect.soft(driveTop.up.disabled, `${theme}: Up disabled at C:/`).toBe(true);
    expect.soft(enabledUp.disabled, `${theme}: Up enabled below a root`).toBe(false);
    expect
      .soft(driveTop.up.background, `${theme}: disabled Up has no raised background`)
      .toBe(enabledUp.background);
    // #6404: dimmed through the --text-disabled colour, not opacity.
    expect.soft(driveTop.up.color, `${theme}: disabled Up is dimmed`).not.toBe(enabledUp.color);
    expect.soft(driveTop.up.opacity, `${theme}: disabled Up has no stacked opacity`).toBe(1);

    // #6396: hovering "…" lights up its background.
    const fold = page.locator(
      "[data-testid=fbg-cell-long-local] [data-testid=file-browser-crumb-overflow]"
    );
    const restBg = await fold.evaluate((el) => getComputedStyle(el).backgroundColor);
    await fold.hover();
    await expect
      .soft(fold, `${theme}: "…" hover background`)
      .not.toHaveCSS("background-color", restBg);
    await parkPointer(page);

    // #6396: a hovered root marker changes colour alike, icon or "C:" text.
    const hoveredRoot = async (cellId: string) => {
      const crumb = page.locator(
        `[data-testid=fbg-cell-${cellId}] [data-testid=file-browser-current-path] .file-browser__crumb--root`
      );
      await crumb.hover();
      // Read the settled colour, not one mid-way through the hover transition.
      const color = await crumb.evaluate(async (el) => {
        // (Longer than --transition-fast; the icon's paths transition on their own.)
        await new Promise((r) => setTimeout(r, 400));
        return getComputedStyle(el.querySelector("svg") ?? el).color;
      });
      await parkPointer(page);
      return color;
    };
    expect
      .soft(await hoveredRoot("long-local"), `${theme}: hovered drive icon colour`)
      .toBe(await hoveredRoot("deep-windows"));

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
    // From a little under the minimum, so the drive and the "…" giving way to
    // the leaf are exercised on every platform (#8119).
    for (let w = 190; w <= 360; w++) {
      sidebar.style.width = `${w}px`;
      await frames();
      const barBox = bar.getBoundingClientRect();
      if (barBox.height > one + 0.5) bad.push(`${w}px: bar is ${barBox.height}px tall`);
      // The leaf is only cut once the middle is fully folded (#6387), and then
      // only the root and the "…" stay beside it (#6396, #6698).
      const groups = nav.querySelectorAll<HTMLElement>(":scope > .file-browser__crumb-group");
      const leaf = groups[groups.length - 1]?.querySelector<HTMLElement>(".file-browser__crumb");
      const head = leaf?.querySelector<HTMLElement>(".file-browser__crumb-head");
      const cut =
        !!leaf &&
        (leaf.scrollWidth > leaf.clientWidth + 1 ||
          (!!head && head.scrollWidth > head.clientWidth + 1));
      // Beside a cut leaf only the root and the "…" may stay (#6396, #6698).
      const fold = nav.querySelector("[data-testid=file-browser-crumb-overflow]") ? 1 : 0;
      // A leaf that fits the bar on its own is never cut (#8119): the drive and
      // the "…" give way first. Its natural width is the measuring copy's.
      const measured = nav.querySelector(".file-browser__crumb-measure")!.children;
      const natural = measured[measured.length - 2]?.getBoundingClientRect().width ?? 0;
      if (cut && natural <= nav.getBoundingClientRect().width - 1) {
        bad.push(`${w}px: the leaf is cut though it fits the bar`);
      }
      const tail = leaf?.querySelector<HTMLElement>(".file-browser__crumb-tail");
      if (cut && (!tail || tail.getBoundingClientRect().right > barBox.right + 0.5)) {
        bad.push(`${w}px: the cut leaf hides its end`);
      }
      if (cut && groups.length > 2 + fold) {
        bad.push(`${w}px: the leaf is cut while ${groups.length - 2 - fold} ancestor(s) show`);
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

test("a cut current folder never shows a bare stub around the minimum width (#7247)", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/visual/harness/file-browser-header.html?theme=dark");
  const gallery = page.locator("[data-testid=file-browser-header-gallery]");
  await gallery.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  /** Resize a cell's sidebar and let the collapse and the gap close settle. */
  const resize = (cellId: string, width: number) =>
    page.evaluate(
      async ([id, w]) => {
        const sidebar = document.querySelector<HTMLElement>(
          `[data-testid=fbg-cell-${id}] .fbg-sidebar`
        )!;
        sidebar.style.width = `${w}px`;
        for (let i = 0; i < 2; i++) {
          await new Promise<void>((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => r()))
          );
          await new Promise((r) => setTimeout(r, 30));
        }
      },
      [cellId, width] as const
    );

  /**
   * Sweep a cell from `from` to 280px: wherever its leaf is cut, the head draws
   * "…" (with characters, or alone), never a clipped letter run into its tail
   * ("pbrowser-menu"). Under the minimum sidebar width, widths where not even
   * the tail fits the bar (with 2px to spare) are skipped: the sidebar cannot
   * get that narrow.
   * Returns the widths where the head drew "…" alone.
   */
  const sweep = async (cellId: string, from: number, problems: string[]) => {
    const cell = page.locator(`[data-testid=fbg-cell-${cellId}]`);
    const ellipsisOnlyAt: number[] = [];
    for (let w = from; w <= 280; w++) {
      await resize(cellId, w);
      const tailFits = await cell.evaluate((el) => {
        const tail = el.querySelector(".file-browser__crumb-group--leaf .file-browser__crumb-tail");
        const nav = el.querySelector("[data-testid=file-browser-current-path]")!;
        return !tail || tail.getBoundingClientRect().right <= nav.getBoundingClientRect().right - 2;
      });
      if (!tailFits && w < MIN_SIDEBAR) continue;
      const where = `${cellId} ${w}px`;
      problems.push(...(await page.evaluate(middleEllipsisProblems)).map((p) => `${where}: ${p}`));
      const state = await cell.evaluate((el) => {
        const head = el.querySelector<HTMLElement>(".file-browser__crumb-head[data-ellipsis-only]");
        if (!head) return null;
        const tail = head.nextElementSibling!.getBoundingClientRect();
        const nav = el.querySelector("[data-testid=file-browser-current-path]")!;
        return {
          // The lone "…" is the head's drawn content, at least its own width.
          content: getComputedStyle(head, "::after").content,
          visibility: getComputedStyle(head).visibility,
          headWidth: head.getBoundingClientRect().width,
          tailInside: tail.right <= nav.getBoundingClientRect().right + 0.5,
        };
      });
      if (!state) continue;
      ellipsisOnlyAt.push(w);
      if (state.content !== '"…"') problems.push(`${where}: the lone head draws ${state.content}`);
      if (state.visibility !== "hidden") problems.push(`${where}: the clipped stub still shows`);
      if (state.headWidth < 5) problems.push(`${where}: the lone "…" is clipped`);
      if (!state.tailInside) problems.push(`${where}: the tail ends past the bar`);
    }
    return ellipsisOnlyAt;
  };

  // The #7247 folder: since #8119 it stays whole from the minimum width up
  // (the drive and the "…" give way first), so it never shows a stub there.
  const problems: string[] = [];
  const short = "issue-7247-narrow";
  const shortName = "pr-file-browser-menu";
  expect(await sweep(short, MIN_SIDEBAR, problems), "#7247 leaf is never cut").toEqual([]);
  await resize(short, MIN_SIDEBAR);
  const shortCell = page.locator(`[data-testid=fbg-cell-${short}]`);
  await expect(
    shortCell.locator(`[data-testid="file-browser-crumb-${shortName}"] .file-browser__crumb-head`)
  ).toHaveCount(0);
  const min = join(SCREENS, "file-browser-header", "issue-7247-min-width.png");
  await shortCell.screenshot({ path: min });
  await testInfo.attach("#7247 at the minimum width (200px)", {
    path: min,
    contentType: "image/png",
  });

  // A leaf wider than the bar is cut; just under the minimum its head has
  // room only for its "…".
  const wide = "long-leaf-narrow";
  const wideName = "a-folder-name-that-is-much-wider-than-the-whole-sidebar-path-bar";
  const ellipsisOnlyAt = await sweep(wide, NARROWEST_7247, problems);
  expect.soft(problems, "no bare stub before a cut folder's tail").toEqual([]);
  expect(ellipsisOnlyAt.length, "some width leaves the head room for its … alone").toBeGreaterThan(
    0
  );

  // The cut leaf keeps its whole name for assistive tech and as its tooltip.
  const wideCell = page.locator(`[data-testid=fbg-cell-${wide}]`);
  const leaf = wideCell.locator(`[data-testid="file-browser-crumb-${wideName}"]`);
  await resize(wide, ellipsisOnlyAt[0]);
  await expect(leaf).toHaveAttribute("aria-label", wideName);
  // Its tooltip is the shared one (#9874), never a native title.
  await expect(leaf).not.toHaveAttribute("title");
  await expect(leaf).toHaveAttribute("data-tooltip", `/srv/${wideName}`);
  const lone = join(SCREENS, "file-browser-header", "issue-7247-ellipsis-only.png");
  await wideCell.screenshot({ path: lone });
  await testInfo.attach(`#7247 lone "…" at ${ellipsisOnlyAt[0]}px`, {
    path: lone,
    contentType: "image/png",
  });
  await resize(wide, MIN_SIDEBAR);
});
