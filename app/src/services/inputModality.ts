/**
 * Focus rings only for keyboard focus (#7498).
 *
 * `:focus-visible` is the browser's guess at "the user navigates by
 * keyboard". For focus moved by script it copies the previous element's state,
 * and a text field (xterm's helper textarea among them) always has a ring. So a
 * pointer action that ends in script focus — clicking an activity-bar item from
 * a terminal, closing a tab with the mouse and landing on its neighbour — drew a
 * full ring on an element the user never reached by keyboard.
 *
 * This tracker records the last input modality on the root element
 * (`data-input-modality="pointer" | "keyboard"`); `global.css` hides the ring on
 * non-text controls while it reads `pointer`. The next real key press brings
 * every ring back. Listeners sit in the capture phase on `window`, so a target
 * that stops propagation (xterm does for keys it handles) is still seen.
 */

/** The root-element attribute that holds the last input modality. */
export const INPUT_MODALITY_ATTR = "data-input-modality";

export type InputModality = "pointer" | "keyboard";

/** Keys that only modify a pointer action (Cmd+click) and are not navigation. */
const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "AltGraph", "CapsLock", "Fn"]);

function setModality(modality: InputModality): void {
  const root = document.documentElement;
  if (root.getAttribute(INPUT_MODALITY_ATTR) !== modality) {
    root.setAttribute(INPUT_MODALITY_ATTR, modality);
  }
}

/** Start tracking the input modality. Returns the teardown. */
export function installInputModality(): () => void {
  const onPointer = () => setModality("pointer");
  const onKey = (e: KeyboardEvent) => {
    if (!MODIFIER_KEYS.has(e.key)) setModality("keyboard");
  };
  const options = { capture: true, passive: true } as const;
  window.addEventListener("pointerdown", onPointer, options);
  // jsdom and older WebKitGTK builds may lack pointer events.
  window.addEventListener("mousedown", onPointer, options);
  window.addEventListener("keydown", onKey, options);
  return () => {
    window.removeEventListener("pointerdown", onPointer, options);
    window.removeEventListener("mousedown", onPointer, options);
    window.removeEventListener("keydown", onKey, options);
    document.documentElement.removeAttribute(INPUT_MODALITY_ATTR);
  };
}
