/**
 * Input types that take no typed text: their keys (Space, arrows) may still be
 * a list's, as on any other control.
 */
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * Whether `target` is (or sits in) a text field: a text-like `<input>`, a
 * `<textarea>` or a `contenteditable`. Every key typed there is the field's —
 * letters, Ctrl/Cmd+A, arrows, Home/End — and never a list's navigation, so
 * every keyboard-navigated list asks this one check before acting on a key.
 */
export function isTextFieldTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  const field = el?.closest?.("input, textarea, [contenteditable='true'], [contenteditable='']");
  if (!field) return false;
  if (field instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(field.type);
  return true;
}
