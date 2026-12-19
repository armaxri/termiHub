/**
 * The inline-action slots a tree row renders beside its row button, in DOM
 * order (#8115): `star` (the favorite toggle), `action` (Connect, Run, a
 * background session's Start or Attach and Stop), `more` (the row's "…").
 * The row's stylesheet places them in this order, so a test pins the order
 * the user sees by pinning this list.
 */
export function treeRowActionSlots(rowButton: Element): string[] {
  const wrapper = rowButton.parentElement;
  if (!wrapper) return [];
  const slots: string[] = [];
  for (const child of Array.from(wrapper.children)) {
    if (child === rowButton) continue;
    const cls = child.classList;
    if (cls.contains("connection-tree__favorite-toggle")) slots.push("star");
    else if (cls.contains("connection-tree__more")) slots.push("more");
    else if (
      cls.contains("connection-tree__connect") ||
      cls.contains("connection-tree__persistent-actions")
    )
      slots.push("action");
    else if (child.querySelector(".connection-tree__connect")) slots.push("action");
  }
  return slots;
}
