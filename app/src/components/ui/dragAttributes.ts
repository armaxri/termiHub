import type { useDraggable } from "@dnd-kit/core";

type DragAttributes = ReturnType<typeof useDraggable>["attributes"];

/** {@link pointerDragAttributes}' results, by dnd-kit's attributes object. */
const STRIPPED = new WeakMap<DragAttributes, DragAttributes>();

/**
 * A draggable's attributes in a pointer-only context: without dnd-kit's
 * `aria-roledescription` ("draggable" / "sortable"), so the row, tab or chip
 * keeps announcing its own role. The description (`aria-describedby`) stays:
 * it names the real keyboard route. Every `useDraggable` / `useSortable` of a
 * pointer-only list passes its attributes through here (#8589, `ui/dndSetup`).
 */
export function pointerDragAttributes(attributes: DragAttributes): DragAttributes {
  // dnd-kit memoises the attributes object; so does this, so a memoised row
  // that takes them as a prop does not re-render on every parent render.
  const cached = STRIPPED.get(attributes);
  if (cached) return cached;
  const rest = { ...attributes } as Partial<DragAttributes>;
  delete rest["aria-roledescription"];
  const stripped = rest as DragAttributes;
  STRIPPED.set(attributes, stripped);
  return stripped;
}
