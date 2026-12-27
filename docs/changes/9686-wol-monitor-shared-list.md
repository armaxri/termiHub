### Fixed

- Network tools: saved Wake-on-LAN devices now work like the HTTP monitors
  beside them. Each device has the shared row menu (right-click, "…",
  Shift+F10: Wake, Edit…, Rename, Duplicate, Move up / down, Delete…), and the
  keys work: arrows move, Space wakes, Enter opens the device in the save
  dialog, F2 renames in place, Delete deletes. A delete now asks first, as in
  every other list, then offers Undo. The devices keep the order you give them
  (#9686).
- Network tools: an HTTP monitor's row menu now has **Duplicate**, which adds a
  copy named "Copy of …" right after it (#9686).
