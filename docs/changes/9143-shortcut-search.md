### Fixed

- Keyboard shortcuts: the shortcuts overlay, Settings ▸ Keyboard and the Settings search now find
  shortcuts the same way (#9143). Keys are found however they are written (`⌘⇧P`, `cmd shift p`,
  `Strg+K`, `Option`), and an action by its other names ("new tab" finds New terminal). `ctrl w`
  finds only Ctrl+W, not every Ctrl row with a "w" in it.
- Settings search: a search for a key offers "Find ‘Ctrl+Shift+W’ in Keyboard shortcuts" instead
  of "No settings or shortcuts match". Show all, Browse keyboard shortcuts and the overlay's Edit
  shortcuts… now keep the search, so Keyboard shows the rows that were found. "cheat sheet",
  "print" and "pdf" find the Keyboard page's Save HTML cheat sheet.
