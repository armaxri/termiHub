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
 */
export function middleEllipsisProblems(): string[] {
  /** Where the "…" the browser draws in `head` ends (x), or `null` if none. */
  const ellipsisEnd = (head: HTMLElement): number | null => {
    const node = head.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE || node.nextSibling) return null;
    const box = head.getBoundingClientRect();
    const probe = document.createElement("span");
    probe.textContent = "\u2026";
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre;left:0;top:0";
    head.appendChild(probe);
    const ellipsis = probe.getBoundingClientRect().width;
    probe.remove();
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
      const prose = /\s/u.test(`${headText}${tailText}`.trim());
      // A hyphenated word may give way at its hyphen (`eu-|central 4`, #6403).
      if (prose && /[^\s-]$/u.test(headText) && /^\S/u.test(tailText))
        problems.push(`"${label}": a word is cut in two at the tail`);
      const end = ellipsisEnd(head);
      const start = tail.getBoundingClientRect().left;
      if (end !== null && Math.abs(start - end) > 1)
        problems.push(
          `"${label}": the tail starts ${(start - end).toFixed(1)}px from the "…" (#6405)`
        );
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
    ".connection-list__group-title",
    ".sidebar-list-item__name",
    ".automation-history__name",
    ".file-browser-host__label",
    ".file-browser__crumb",
    ".tab__title",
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
