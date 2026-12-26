### Fixed

- Automations: a step can now move into and out of a Condition or Loop. Drag it by
  its handle into any list (a condition's Then or Otherwise, a loop's Do) or back
  out, or use its menu: **Move to ▸**, **Move out**, **Move into** the condition or
  loop right above, and **Wrap in condition** / **Wrap in loop**. Before, each list
  was its own drag area, so a step had to be deleted and rebuilt by hand (#9306).
- Automations: the step menu now uses the shared row-menu items, with their key
  hints. A step's handle moves it with the same keys as every list
  (<kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>
  instead of a plain arrow), leaves or enters a condition or loop with
  <kbd>←</kbd> / <kbd>→</kbd> in the same chord, and <kbd>Delete</kbd> deletes it,
  with Undo (#9306).
