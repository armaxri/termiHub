/**
 * #6388: a label cut in its middle reads `Edge gateway…datacenter rack`, never
 * `Edge gate…    datacenter rack` (a gap after the ellipsis) and, when it has
 * spaces, never `Production…tacenter` (a word cut in two at the tail).
 *
 * Runs in the page (`page.evaluate(middleEllipsisProblems)`): for every
 * middle-truncated label whose head is actually ellipsized on screen, its
 * visible tail must not start with a space, and a label with spaces must be
 * cut between two words.
 */
export function middleEllipsisProblems(): string[] {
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
      if (prose && /\S$/u.test(headText) && /^\S/u.test(tailText))
        problems.push(`"${label}": a word is cut in two at the tail`);
    }
  }
  return problems;
}
