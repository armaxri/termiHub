### Fixed

- Keyboard shortcuts: **Import shortcuts** shows a preview before anything changes (#8911).
  It lists what will change, entries whose key another action has (skipped unless ticked)
  and entries that are skipped, with the reason: an unknown action, a key the recorder
  refuses, or an old default. The toast counts only what was applied ("Imported 9
  shortcuts, skipped 3") and keeps the Undo.
- Keyboard shortcuts: an exported file now records the system it came from. A Mac file
  imported on Windows or Linux converts <kbd>Cmd</kbd> to <kbd>Ctrl</kbd> (and the reverse
  on a Mac) instead of binding the Win or Super key. Older files without the field still
  import.
