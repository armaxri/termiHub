import { CSS, type Transform } from "@dnd-kit/utilities";
import { rectToLayoutScale } from "@/utils/interfaceZoom";

/**
 * A `useSortable` transform as the CSS `transform` of its item, in layout px
 * (#8738). dnd-kit works out where a sortable item and its neighbours move
 * from `getBoundingClientRect()` and the pointer (viewport px), and the item
 * writes that as a `translate()` inside the zoomed `<html>`, which the
 * interface zoom scales again: zoomed, a dragged tab's neighbours shifted by
 * a tab width times the zoom. Every sortable item writes its transform
 * through here, so the shift is converted once, in one place.
 *
 * A dnd-kit modifier cannot do this: modifiers change only the dragged item's
 * transform, not the shifts the sorting strategy gives its neighbours. And
 * measuring rects in layout px would part them from the pointer coordinates
 * the collision detection compares them with. Scales stay as they are: they
 * are ratios, which the zoom does not change.
 *
 * `scale` defaults to {@link rectToLayoutScale}.
 */
export function sortableTransform(
  transform: Transform | null,
  scale: number = rectToLayoutScale()
): string | undefined {
  if (!transform) return undefined;
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return CSS.Transform.toString({ ...transform, x: transform.x / s, y: transform.y / s });
}
