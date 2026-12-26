/**
 * The reason an "off with a reason" control (#9023) gives, or `null` when it
 * is on: the control is `aria-disabled="true"` and its `aria-describedby`
 * names the reason. The first described element is the reason; a caller may
 * describe the control by more lines after it.
 *
 * @param control - A Button or menu row.
 * @returns The reason's text, or `null` while the control is on.
 */
export function offReasonOf(control: Element | null): string | null {
  if (!control || control.getAttribute("aria-disabled") !== "true") return null;
  const first = control.getAttribute("aria-describedby")?.split(/\s+/)[0];
  if (!first) return null;
  return control.ownerDocument.getElementById(first)?.textContent ?? null;
}
