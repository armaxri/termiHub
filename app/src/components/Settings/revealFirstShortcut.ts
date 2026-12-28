/** The nearest ancestor of `el` that scrolls vertically, or `null`. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * Bring the first shortcut group of a filtered table into view (#9778): when
 * it is below the fold or hidden under the pinned search bar, scroll so its
 * top sits right under the pinned bar. Focus is not moved, so typing goes on in the
 * search field. Does nothing when the group is already in view.
 *
 * @param groups - The table container; its first child is the first group.
 * @param searchBar - The pinned search bar above it, if any.
 */
export function revealFirstShortcut(
  groups: HTMLElement | null,
  searchBar: HTMLElement | null
): void {
  const first = groups?.firstElementChild;
  if (!groups || !first) return;
  const scroller = scrollParent(groups);
  if (!scroller) return;
  const area = scroller.getBoundingClientRect();
  // Where the group's top lands under the bar once the bar is pinned: the
  // area's top, the bar's sticky offset and its height. The table follows the
  // bar directly, so that is also where it sits while the bar is not pinned.
  const top = searchBar
    ? area.top + (parseFloat(getComputedStyle(searchBar).top) || 0) + searchBar.offsetHeight
    : area.top;
  const target = first.getBoundingClientRect();
  if (target.top >= top - 1 && target.top < area.bottom) return;
  scroller.scrollTop += target.top - top;
}
