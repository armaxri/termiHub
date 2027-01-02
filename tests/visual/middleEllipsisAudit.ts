/**
 * #6388: a label cut in its middle reads `Edge gateway…datacenter rack`, never
 * `Edge gate…    datacenter rack` (a gap after the ellipsis) and, when it has
 * spaces, never `Production…tacenter` (a word cut in two at the tail).
 *
 * Runs in the page (`page.evaluate(middleEllipsisProblems)`): for every
 * middle-truncated label whose head is actually ellipsized on screen, its
 * visible tail must not start with a space, and a label with spaces must be
 * cut between two words.
 *
 * #6405: the browser's `text-overflow: ellipsis` drops whole characters, so
 * the "…" can end up to a character short of the head's box. The tail must
 * start right at the drawn "…" (within ~1px), not at the end of the head's box.
 * Where the "…" is drawn is worked out the way the browser places it: after
 * the longest prefix of the head that leaves room for the ellipsis.
 *
 * #6413: names are cut in their middle, prose at its end. A name label (see
 * `names` below) that the browser cut at its end is a problem too.
 *
 * #6484: where the browser draws the "…" is worked out with the width it
 * really reserves for it (its shaped advance, rounded up to 1/64 px), so a head
 * squeezed a fraction of a pixel below its snapped width, which drops a
 * character and leaves its width blank (`Kubernete…  production cluster`), is
 * flagged as a gap.
 *
 * #6471: a cut head always draws its "…". A head squeezed narrower than its
 * first character and "…" (a long sibling-aware tail in a narrow row) shows a
 * bare stub, `Kproduction cluster`, with no sign that anything was cut.
 *
 * #7247: a path segment's head that narrow draws "…" alone instead
 * (`data-ellipsis-only`); one that does not reads `pbrowser-menu`.
 */
export function middleEllipsisProblems(): string[] {
  const JOINT = /[\s./:_-]/u;
  /** What is wrong with where a name is cut (#6413). */
  const nameCutProblems = (head: HTMLElement, tail: HTMLElement, label: string): string[] => {
    const out: string[] = [];
    const text = head.textContent ?? "";
    const tailText = tail.textContent ?? "";
    const firstSpace = text.search(/\s/u);
    const firstWord = firstSpace < 0 ? text.length : firstSpace;
    const min = firstWord <= 10 ? firstWord : Math.min(6, text.length);
    // Shorter than its first word although the label has room for it and the tail.
    if (drawn < min) {
      const range = document.createRange();
      range.setStart(head.firstChild!, 0);
      range.setEnd(head.firstChild!, min);
      const needed = range.getBoundingClientRect().width + 12 + tail.getBoundingClientRect().width;
      if (head.parentElement!.getBoundingClientRect().width >= needed)
        out.push(`"${label}": the head shows less than its first word`);
    }
    if (/\s/u.test(text[drawn - 1] ?? "")) out.push(`"${label}": a space before the "…"`);
    // A word cut in two before the "…" although a joint was within reach.
    const last = text[drawn - 1] ?? "";
    const next = text[drawn] ?? "";
    if (drawn > min && last && next && !JOINT.test(last) && !JOINT.test(next)) {
      for (let i = drawn - 1; i >= Math.max(min, drawn - 4); i--) {
        if (JOINT.test(text[i]) && !JOINT.test(text[i - 1] ?? " ")) {
          out.push(`"${label}": the head is cut mid-word, a joint is ${drawn - i} back`);
          break;
        }
      }
    }
    // The tail starts mid-segment although a separator was within reach.
    const before = text[text.length - 1] ?? "";
    if (before && !JOINT.test(before) && !JOINT.test(tailText[0] ?? " ")) {
      const reach = Array.from(tailText.slice(1, 5));
      if (reach.some((c) => JOINT.test(c)))
        out.push(`"${label}": the tail starts mid-word, a joint is within reach`);
    }
    // The full name is the label's text and shows on hover.
    const root = head.parentElement!;
    const full = `${text}${tailText}`;
    if ((root.textContent ?? "") !== full) out.push(`"${label}": the label's text is not the name`);
    let tooltip = false;
    for (
      let n: HTMLElement | null = root, depth = 0;
      n && depth < 8;
      n = n.parentElement, depth++
    ) {
      // A native title, or the shared tooltip's text a status-bar item keeps (#8716).
      const title = n.getAttribute("title") ?? n.getAttribute("data-tooltip") ?? "";
      if (n.dataset.fullTextTooltip !== undefined || title.includes(full.trim())) tooltip = true;
      if (tooltip) break;
    }
    if (!tooltip) out.push(`"${label}": the cut name has no tooltip with its full text`);
    return out;
  };
  /** How many UTF-16 units of `head` the browser draws before its "…" (set by `ellipsisEnd`). */
  let drawn = 0;
  /** The width of "…" in the head `ellipsisEnd` measured last. */
  let ellipsisWidth = 0;
  /** Where the "…" the browser draws in `head` ends (x), or `null` if none. */
  const ellipsisEnd = (head: HTMLElement): number | null => {
    drawn = 0;
    const node = head.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE || node.nextSibling) return null;
    const box = head.getBoundingClientRect();
    const probe = document.createElement("span");
    probe.textContent = "\u2026";
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre;left:0;top:0";
    head.appendChild(probe);
    // #6484: Chromium reserves the "…" at its shaped advance rounded up to a
    // layout unit (1/64 px), about 0.1px wider than the span's: a head that
    // leaves room only for the span's "…" loses its last character to it.
    const style = getComputedStyle(head);
    const ctx = new OffscreenCanvas(1, 1).getContext("2d")!;
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const shaped = Math.ceil(ctx.measureText("\u2026").width * 64 - 1e-6) / 64;
    const ellipsis = Math.max(probe.getBoundingClientRect().width, shaped);
    probe.remove();
    ellipsisWidth = ellipsis;
    const text = node.textContent ?? "";
    const range = document.createRange();
    let end = box.left;
    // Code point by code point: the last one whose end leaves room for "…".
    for (let i = 0; i < text.length; ) {
      const step = (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
      range.setStart(node, 0);
      range.setEnd(node, i + step);
      const right = range.getBoundingClientRect().right;
      if (right - box.left + ellipsis > box.width + 0.01) break;
      end = right;
      i += step;
      drawn = i;
    }
    // A box narrower than "…" itself clips it at its end.
    return Math.min(end + ellipsis, box.right);
  };
  /** Every middle-truncated label in the app: its head and tail classes. */
  const pairs: [string, string][] = [
    ["middle-ellipsis__head", "middle-ellipsis__tail"],
    ["ui-truncate__head", "ui-truncate__tail"],
    ["tab__title-head", "tab__title-tail"],
    ["file-browser__crumb-head", "file-browser__crumb-tail"],
    // A transfer row's folder (#5625, #10306).
    ["transfer-row__path-head", "transfer-row__path-tail"],
  ];
  const problems: string[] = [];
  for (const [headClass, tailClass] of pairs) {
    for (const head of Array.from(document.querySelectorAll<HTMLElement>(`.${headClass}`))) {
      const tail = head.nextElementSibling;
      if (!tail?.classList.contains(tailClass)) continue;
      // Only a head the browser actually cut shows "…" (or nothing at all).
      if (head.scrollWidth <= head.clientWidth + 1) continue;
      const headText = head.textContent ?? "";
      const tailText = tail.textContent ?? "";
      const label = `${headText}|${tailText}`;
      // An agent tab's ` · <shell>` suffix is a separator, not a gap (#5956).
      if (/^\s/u.test(tailText) && !tailText.startsWith(" · "))
        problems.push(`"${label}": the tail after "…" starts with a space`);
      // A folder's tail starts at its separator (`…/Q4`): a path is no prose.
      const prose =
        headClass !== "transfer-row__path-head" && /\s/u.test(`${headText}${tailText}`.trim());
      // A hyphenated word may give way at its hyphen (`eu-|central 4`, #6403),
      // a host name at a label's dot (`SSH: build.|example.com:22`, #6415).
      if (prose && /[^\s.-]$/u.test(headText) && /^\S/u.test(tailText))
        problems.push(`"${label}": a word is cut in two at the tail`);
      const end = ellipsisEnd(head);
      const start = tail.getBoundingClientRect().left;
      // A tail on the line under its head (`ui-truncate--wrap`, #6413) has no gap.
      const wrapped = tail.getBoundingClientRect().top >= head.getBoundingClientRect().bottom - 1;
      if (end !== null && !wrapped && Math.abs(start - end) > 1)
        problems.push(
          `"${label}": the tail starts ${(start - end).toFixed(1)}px from the "…" (#6405)`
        );
      // #6413: a name (every middle cut but a tab title, a path segment, a
      // transfer row's folder and a status bar label, which fit themselves) is cut at a word's end on both sides of the "…", never
      // after a space, never shorter than its first word, and its full text
      // is its accessible text and its tooltip.
      const name =
        headClass !== "tab__title-head" &&
        headClass !== "file-browser__crumb-head" &&
        headClass !== "transfer-row__path-head" &&
        !head.parentElement?.classList.contains("middle-ellipsis--whole-head") &&
        // The status bar fits its own labels into its items (#6390).
        !head.parentElement?.classList.contains("status-bar__label");
      // #6471: a cut head draws its "…": one narrower than "…" is clipped
      // bare (`Kproduction cluster`). A name keeps at least one character
      // before it too; a host in the status bar may give way to "…" alone
      // in its short form (#6415). A label kept for screen readers only
      // (clipped to nothing, the status bar's short form) draws nothing.
      const holder = head.parentElement!;
      const shown =
        holder.getBoundingClientRect().width > 1 && getComputedStyle(holder).clip === "auto";
      // #7247: a path segment too narrow for its first character and "…"
      // must draw "…" alone (`data-ellipsis-only`), never `pbrowser-menu`.
      const bareSegment =
        headClass === "file-browser__crumb-head" && !head.hasAttribute("data-ellipsis-only");
      if (
        end !== null &&
        drawn === 0 &&
        shown &&
        (name || bareSegment || head.getBoundingClientRect().width + 0.01 < ellipsisWidth)
      )
        problems.push(`"${label}": the cut head has no room for its "…" (#6471)`);
      if (end !== null && name) problems.push(...nameCutProblems(head, tail as HTMLElement, label));
      // #6439: the tail is the name's distinguishing end (a file's
      // extension): its label never clips it, the head gives way instead.
      const tailRight = tail.getBoundingClientRect().right;
      for (const box of name ? [head.parentElement, head.parentElement?.parentElement] : []) {
        if (!box || getComputedStyle(box).overflowX === "visible") continue;
        if (tailRight > box.getBoundingClientRect().right + 1) {
          problems.push(`"${label}": the tail is cut off by its label`);
          break;
        }
      }
    }
  }
  // #6403 review: a scheme is shown whole or dropped, never as a stub
  // (`tft… 192.168.1.20:6969`): a scheme on the label's line is never clipped.
  const schemes = Array.from(
    document.querySelectorAll<HTMLElement>(
      ".service-address__scheme, .middle-ellipsis--whole-head > .middle-ellipsis__head"
    )
  );
  for (const scheme of schemes) {
    const line = scheme.parentElement!.getBoundingClientRect();
    const box = scheme.getBoundingClientRect();
    if (box.width === 0 || box.top >= line.bottom - 1) continue; // dropped: off the line
    const clipped = scheme.scrollWidth > scheme.clientWidth + 1 || box.right > line.right + 1;
    if (clipped)
      problems.push(`"${scheme.parentElement!.textContent}": the scheme is cut to a stub`);
  }
  // #6413: one rule app-wide. A name (connection, folder, agent, host,
  // workspace, automation, schedule, path segment) is cut in its middle, so its
  // distinguishing end stays visible; only prose (descriptions, messages) is
  // cut at its end. A name label the browser ellipsized at its end is flagged.
  const names = [
    ".connection-tree__label",
    ".automation-history__name",
    ".automation-history__terminal-name",
    ".file-browser-host__label",
    ".file-browser__crumb",
    ".tab__title",
    // #6439: the names in dialogs, menus and file lists.
    ".oc-row__title",
    ".close-loss__row-name",
    ".ui-pick-row__name",
    ".broadcast-target-row__title",
    ".running-sessions__title",
    ".folder-appearance__name",
    ".connection-path-dialog__label",
    ".shared-credentials__name",
    ".layout-tab__name",
    ".tab-group-chip__name",
    ".tab-list-menu__title",
    ".command-palette__label",
    ".command-palette__target",
    ".recent-sessions__autocomplete-title",
    ".file-browser__name",
    ".transfer-row__name",
    ".file-bookmarks__name",
    ".file-browser__menu-folder-name",
    ".rd-clipboard__file",
  ];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(names.join(", ")))) {
    // A middle-cut label: its head is what gives way, checked above.
    if (el.querySelector('[class*="__head"]')) continue;
    if (getComputedStyle(el).textOverflow !== "ellipsis") continue;
    if (el.scrollWidth <= el.clientWidth + 1) continue;
    problems.push(`"${(el.textContent ?? "").trim()}": a name is cut at its end (#6413)`);
  }
  return problems;
}
