/**
 * The shared-row guard (#8097, #8114): what makes a sidebar list row at rest
 * more than a Connections row. Every list built on the shared tree row
 * (automations, schedules, services, monitors, workspaces) is checked the same
 * way: one line, as tall as a tree row, at most one mark, and no control that
 * shows without the row being pointed at, focused or selected.
 */

/** The rows the guard checks: every list row built on the shared tree row. */
export const SHARED_ROW_SELECTOR = ".automation-item, .tree-list-row";

/**
 * The problems of every shared row on the page, as "<row name>: <problem>".
 * Runs in the page; `selector` picks the row wrappers (default: all of them).
 */
export function busyRestRows(selector?: string): string[] {
  const out: string[] = [];
  const rowsSelector = selector ?? ".automation-item, .tree-list-row";
  const folder = document.querySelector<HTMLElement>(".connection-tree__folder");
  const token = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--row-height-tree")
  );
  const lineHeight =
    folder?.getBoundingClientRect().height ?? (Number.isNaN(token) ? undefined : token);
  /** The opacity the user sees: the element's times every ancestor's up to the row. */
  const shownOpacity = (el: HTMLElement, row: HTMLElement): number => {
    let opacity = 1;
    for (let node: HTMLElement | null = el; node && node !== row; node = node.parentElement)
      opacity *= Number(getComputedStyle(node).opacity);
    return opacity;
  };
  for (const row of Array.from(document.querySelectorAll<HTMLElement>(rowsSelector))) {
    const item = row.querySelector<HTMLElement>("[role=treeitem]");
    if (!item) continue;
    const name = item.getAttribute("aria-label") ?? "";
    const box = item.getBoundingClientRect();
    if (box.height === 0) continue;
    const tops = new Set(
      Array.from(item.querySelectorAll<HTMLElement>("svg, .connection-tree__label")).map((el) =>
        Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)
      )
    );
    if ([...tops].some((top) => Math.abs(top - (box.top + box.height / 2)) > 2))
      out.push(`${name}: more than one line`);
    if (lineHeight !== undefined && Math.abs(box.height - lineHeight) > 0.5)
      out.push(`${name}: ${box.height}px tall, a folder row is ${lineHeight}px`);
    if (item.querySelectorAll(".automation-item__mark, .tree-row-mark").length > 1)
      out.push(`${name}: more than one mark`);
    const active = row.matches(":hover, :focus-within, .ui-row--selected");
    for (const control of Array.from(
      row.querySelectorAll<HTMLElement>("button, input, a, [role=switch]")
    )) {
      if (control === item || active) continue;
      if (shownOpacity(control, row) > 0)
        out.push(
          `${name}: "${control.getAttribute("aria-label") ?? control.textContent}" shows at rest`
        );
    }
  }
  return out;
}
