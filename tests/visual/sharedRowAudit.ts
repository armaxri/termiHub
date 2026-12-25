/**
 * The shared-row guard (#8097, #8114): what makes a sidebar list row at rest
 * more than a Connections row. Every list built on the shared tree row
 * (automations, schedules, services, monitors, workspaces) is checked the same
 * way: one line, as tall as a tree row, at most one mark, and no control that
 * shows without the row being pointed at, focused or selected. The one second
 * line is a search's: the text it matched under the name (#8570).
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
    // A search that matched another of the row's texts shows that text under
    // the name (#8570), as Connections does: the row button is `described`
    // and grows to two lines. Only then: the name and that line are one line
    // each, stacked, and the icons and marks stay centred on the row.
    const hitLine = item.classList.contains("connection-tree__item--described")
      ? item.querySelector<HTMLElement>(".connection-tree__text > .connection-tree__description")
      : null;
    const centred = hitLine
      ? Array.from(
          item.querySelectorAll<HTMLElement>(
            "svg:not(.connection-tree__text svg), .connection-tree__text"
          )
        )
      : Array.from(item.querySelectorAll<HTMLElement>("svg, .connection-tree__label"));
    const tops = new Set(
      centred.map((el) =>
        Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)
      )
    );
    if ([...tops].some((top) => Math.abs(top - (box.top + box.height / 2)) > 2))
      out.push(`${name}: more than one line`);
    if (hitLine) {
      const label = item.querySelector<HTMLElement>(".connection-tree__label");
      // Two lines of text are at least twice its font size tall; one is less.
      const oneLine = (el: HTMLElement) =>
        el.getBoundingClientRect().height < 1.9 * parseFloat(getComputedStyle(el).fontSize);
      if (!label || !oneLine(label)) out.push(`${name}: its name wraps`);
      if (!oneLine(hitLine)) out.push(`${name}: its search line wraps`);
      if (label && hitLine.getBoundingClientRect().top < label.getBoundingClientRect().bottom - 1)
        out.push(`${name}: its search line is not under its name`);
      if (lineHeight !== undefined && (box.height <= lineHeight || box.height > 2 * lineHeight))
        out.push(
          `${name}: ${box.height}px tall with a search line, a folder row is ${lineHeight}px`
        );
    } else if (lineHeight !== undefined && Math.abs(box.height - lineHeight) > 0.5)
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

/**
 * The names of the shared rows drawn selected (#8143). Runs in the page. At
 * rest, before the user picks a row, it must be empty in every list: the
 * list's Tab entry row is not a selection, as in Connections and Services.
 */
export function selectedRestRows(selector?: string): string[] {
  const rowsSelector = selector ?? ".automation-item, .tree-list-row";
  return Array.from(document.querySelectorAll<HTMLElement>(rowsSelector))
    .filter(
      (row) =>
        row.matches(".ui-row--selected") ||
        row.querySelector("[role=treeitem][aria-selected=true]") !== null
    )
    .map((row) => row.querySelector("[role=treeitem]")?.getAttribute("aria-label") ?? "");
}

/** One inline action a tree row shows: its slot and where it starts. */
export interface ShownRowAction {
  /** `star`, `action` (Connect, Run, Start, Attach and Stop) or `more` (the "…"). */
  slot: string;
  /** Its left edge, in page pixels. */
  left: number;
}

/**
 * The inline actions the `index`-th tree row wrapper (`.connection-tree__item-row`,
 * the Connections tree's and every shared row's) shows, left to right (#8115).
 * Runs in the page. An action counts as shown when it is drawn: not
 * `display: none`, with a width and a visible opacity up to the row.
 */
export function shownRowActions(index: number): ShownRowAction[] {
  const row = document.querySelectorAll<HTMLElement>(".connection-tree__item-row")[index];
  if (!row) return [];
  const drawn = (el: HTMLElement): boolean => {
    if (el.getBoundingClientRect().width === 0) return false;
    for (let node: HTMLElement | null = el; node && node !== row; node = node.parentElement) {
      const cs = getComputedStyle(node);
      if (cs.display === "none" || Number(cs.opacity) === 0) return false;
    }
    return true;
  };
  const out: ShownRowAction[] = [];
  for (const child of Array.from(row.children) as HTMLElement[]) {
    const cls = child.classList;
    const slot = cls.contains("connection-tree__favorite-toggle")
      ? "star"
      : cls.contains("connection-tree__more")
        ? "more"
        : cls.contains("connection-tree__connect") ||
            cls.contains("connection-tree__persistent-actions")
          ? "action"
          : null;
    if (!slot) continue;
    const buttons = child.matches("button")
      ? [child]
      : Array.from(child.querySelectorAll<HTMLElement>("button"));
    const shown = buttons.filter(drawn);
    if (shown.length === 0) continue;
    out.push({ slot, left: Math.min(...shown.map((b) => b.getBoundingClientRect().left)) });
  }
  return out.sort((a, b) => a.left - b.left);
}

/** The one order of a tree row's inline actions (#8115). */
const ROW_ACTION_ORDER = ["star", "action", "more"] as const;

/**
 * Where a row's actions break the one order (#8115): not in star, action, "…"
 * order, or not where the reference state put them. `state` names the state
 * for the message; `reference` is the first state's actions.
 */
export function rowActionOrderProblems(
  name: string,
  state: string,
  actions: readonly ShownRowAction[],
  reference: readonly ShownRowAction[]
): string[] {
  const out: string[] = [];
  const slots = actions.map((a) => a.slot);
  const ranks = slots.map((s) => ROW_ACTION_ORDER.indexOf(s as (typeof ROW_ACTION_ORDER)[number]));
  if (ranks.some((r, i) => i > 0 && r <= ranks[i - 1]))
    out.push(`${name} (${state}): actions read ${slots.join(", ")}`);
  const refSlots = reference.map((a) => a.slot);
  if (slots.join() !== refSlots.join())
    out.push(`${name} (${state}): shows ${slots.join(", ")}, not ${refSlots.join(", ")}`);
  else
    actions.forEach((a, i) => {
      if (Math.abs(a.left - reference[i].left) > 0.5)
        out.push(`${name} (${state}): ${a.slot} moved ${a.left - reference[i].left}px`);
    });
  return out;
}
