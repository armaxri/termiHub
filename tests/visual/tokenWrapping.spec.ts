/**
 * #6392: long paths, hosts and URLs in narrow places wrap only at their
 * joints. `overflow-wrap: anywhere` broke them at any letter (`/var/log/kube-
 * exec-with-a-long-fol` / `der`, `Could not reach agent-` / `down.example.com.`).
 * The gallery (harness/token-wrapping.html) renders the real agent reason line,
 * a plugin's declared folders and two service rows at the minimum and the
 * default sidebar width. Each character is measured with a Range: every line
 * must end at a space or after a joint (`/ \ - _ . : @`), a host in a reason
 * stays on one line, and a wrapped folder's later lines hang under its first.
 *
 * #6406 adds a script step's source path and a tunnel diagram's host titles to
 * the gallery, and two dialogs at the minimum window holding a long path: the
 * recording preview and the spawn picker's folder.
 *
 * #6416 adds a file server's transfer in flight (`CurrentTransfers`, split out
 * of `ServerAccessLog` so it renders without a backend), its path joined by `_`.
 *
 * #8137 put the service rows on the shared one-line tree row: their name is cut
 * on one line and their reason is in the tooltip. Those cells now check that the
 * row keeps one line and stays inside its box. They are no longer wrap cells.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { SCREENS } from "./surfaces";

const THEMES = ["dark", "light"] as const;

test.use({ viewport: { width: 1000, height: 900 } });

/** Per cell: what is wrong with how its text wraps. */
interface CellReport {
  id: string;
  lines: number;
  /** The narrowest width the cell is shown at: its text must wrap there. */
  narrow: boolean;
  /** A sidebar row: it keeps one line at every width (#8137). */
  oneLine: boolean;
  issues: string[];
}

/** The app's minimum window (`minWidth`/`minHeight` in tauri.conf.json). */
const MIN_WINDOW = { width: 800, height: 600 };

/** Each dialog of the gallery's `?dialog=`, and the element holding its path. */
const DIALOGS = [
  { dialog: "recording", box: ".recording-save__preview" },
  { dialog: "spawn", box: ".spawn-picker__path-text" },
] as const;

/**
 * Every `twg-cell-*` on the page: each line break must be at a space or after
 * a joint, a `data-whole` host on one line, a `data-hanging` folder indented,
 * and nothing past the cell's `data-twg-box` (the cell itself when it is one).
 */
async function auditCells(page: Page): Promise<CellReport[]> {
  return page.evaluate(() => {
    const JOINTS = "/\\-_.:@";

    /** One measured character: its text, line top, left, and the block it is in. */
    interface Char {
      ch: string;
      top: number;
      left: number;
      height: number;
      block: Element;
      /** Whether whitespace (or a block edge) came right before it. */
      spaceBefore: boolean;
    }

    /** The nearest block-level ancestor: lines are counted per block. */
    const blockOf = (node: Node): Element => {
      let el = node.parentElement!;
      while (getComputedStyle(el).display.startsWith("inline")) el = el.parentElement!;
      return el;
    };

    /** Every visible non-space character under `root`, in order. */
    const measure = (root: Element): Char[] => {
      const out: Char[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let space = true;
      let lastBlock: Element | null = null;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? "";
        const block = blockOf(n);
        if (block !== lastBlock) space = true;
        lastBlock = block;
        for (let i = 0; i < text.length; i++) {
          if (/\s/.test(text[i])) {
            space = true;
            continue;
          }
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const rects = range.getClientRects();
          if (rects.length === 0) continue;
          const r = rects[0];
          out.push({
            ch: text[i],
            top: r.top,
            left: r.left,
            height: r.height,
            block,
            spaceBefore: space,
          });
          space = false;
        }
      }
      return out;
    };

    return Array.from(document.querySelectorAll<HTMLElement>("[data-testid^=twg-cell-]")).map(
      (cell) => {
        const issues: string[] = [];
        const box = cell.matches("[data-twg-box]")
          ? cell
          : cell.querySelector<HTMLElement>("[data-twg-box]")!;
        const chars = measure(box);
        const context = (i: number) =>
          chars
            .slice(Math.max(0, i - 12), i)
            .map((c) => c.ch)
            .join("") +
          " | " +
          chars
            .slice(i, i + 12)
            .map((c) => c.ch)
            .join("");

        // Every line break is at a space or right after a joint.
        let lines = 1;
        for (let i = 1; i < chars.length; i++) {
          const a = chars[i - 1];
          const b = chars[i];
          if (a.block !== b.block) continue;
          if (b.top < a.top + Math.min(a.height, b.height) / 2) continue;
          lines++;
          if (!b.spaceBefore && !JOINTS.includes(a.ch)) {
            issues.push(`breaks inside a word: "${context(i)}"`);
          }
        }

        // A host in a reason sentence stays on one line.
        const whole = cell.dataset.whole;
        if (whole) {
          const flat = chars.map((c) => c.ch).join("");
          const at = flat.indexOf(whole);
          if (at < 0) issues.push(`"${whole}" is not shown whole`);
          else {
            const tops = new Set(chars.slice(at, at + whole.length).map((c) => Math.round(c.top)));
            if (tops.size > 1) issues.push(`"${whole}" wraps over ${tops.size} lines`);
          }
        }

        // A wrapped folder's later lines start right of its first.
        if (cell.dataset.hanging !== undefined) {
          for (const li of Array.from(box.querySelectorAll("li"))) {
            const own = measure(li);
            const first = own[0];
            for (let i = 1; i < own.length; i++) {
              if (own[i].top >= own[i - 1].top + own[i].height / 2 && own[i].left <= first.left) {
                issues.push(`"${li.textContent}" wraps without a hanging indent`);
                break;
              }
            }
          }
        }

        // Nothing runs past its box.
        for (const el of Array.from(box.querySelectorAll<HTMLElement>("*"))) {
          const r = el.getBoundingClientRect();
          const b = box.getBoundingClientRect();
          if (r.width > 0 && r.right > b.right + 1) {
            issues.push(`${el.className || el.tagName} runs past the box`);
            break;
          }
        }
        return {
          id: cell.dataset.testid!.replace("twg-cell-", ""),
          lines,
          narrow: cell.dataset.narrow !== undefined,
          oneLine: cell.dataset.oneLine !== undefined,
          issues,
        };
      }
    );
  });
}

test("paths, hosts and URLs wrap only at their joints", async ({ page }, testInfo) => {
  for (const theme of THEMES) {
    await page.goto(`/tests/visual/harness/token-wrapping.html?theme=${theme}`);
    const gallery = page.locator("[data-testid=token-wrapping-gallery]");
    await gallery.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // Rows settle their action slots after first paint: wait until the layout holds still.
    await expect
      .poll(
        async () => {
          const shape = () =>
            page.evaluate(() =>
              Array.from(document.querySelectorAll("[data-twg-box] *"))
                .map((el) => {
                  const r = el.getBoundingClientRect();
                  return `${r.width}x${r.height}`;
                })
                .join(",")
            );
          const before = await shape();
          await page.waitForTimeout(300);
          return before === (await shape());
        },
        { timeout: 10_000 }
      )
      .toBe(true);

    const cells = await auditCells(page);

    expect(cells.length, `${theme}: every gallery cell rendered`).toBe(16);
    for (const c of cells) {
      expect.soft(c.issues, `${theme} / ${c.id}`).toEqual([]);
    }
    // The narrow cells really wrap, so the check above has breaks to judge.
    const narrow = cells.filter((c) => c.narrow && !c.oneLine && !c.id.startsWith("agent-reason-"));
    for (const c of narrow) expect.soft(c.lines, `${theme} / ${c.id} wraps`).toBeGreaterThan(1);
    // A sidebar row keeps one line, its name cut, at every width (#8137).
    const rows = cells.filter((c) => c.oneLine);
    expect(rows.length, `${theme}: the service rows rendered`).toBe(4);
    for (const c of rows) expect.soft(c.lines, `${theme} / ${c.id} keeps one line`).toBe(1);

    const file = join(SCREENS, "token-wrapping", `gallery-${theme}.png`);
    await gallery.screenshot({ path: file });
    await testInfo.attach(`token wrapping (${theme})`, { path: file, contentType: "image/png" });
  }
});

test("a long path in a dialog wraps only at its joints", async ({ page }, testInfo) => {
  await page.setViewportSize(MIN_WINDOW);
  for (const theme of THEMES) {
    for (const { dialog, box } of DIALOGS) {
      await page.goto(`/tests/visual/harness/token-wrapping.html?theme=${theme}&dialog=${dialog}`);
      const el = page.locator(box);
      await el.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      // The dialog opens with an animation: audit it once it holds still.
      await expect
        .poll(
          async () => {
            const before = await el.boundingBox();
            await page.waitForTimeout(300);
            return JSON.stringify(before) === JSON.stringify(await el.boundingBox());
          },
          { timeout: 10_000 }
        )
        .toBe(true);
      // The path's own element is the cell and its box.
      await el.evaluate((node, id) => {
        node.setAttribute("data-testid", `twg-cell-${id}`);
        node.setAttribute("data-twg-box", "");
        node.setAttribute("data-narrow", "");
      }, dialog);

      const cell = (await auditCells(page)).find((c) => c.id === dialog);
      expect(cell, `${theme} / ${dialog} audited`).toBeDefined();
      if (!cell) continue;
      expect.soft(cell.issues, `${theme} / ${dialog}`).toEqual([]);
      expect.soft(cell.lines, `${theme} / ${dialog} wraps`).toBeGreaterThan(1);

      const file = join(SCREENS, "token-wrapping", `dialog-${dialog}-${theme}.png`);
      await page.screenshot({ path: file });
      await testInfo.attach(`${dialog} dialog (${theme})`, {
        path: file,
        contentType: "image/png",
      });
    }
  }
});
