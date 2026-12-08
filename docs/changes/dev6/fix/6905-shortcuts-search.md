### Fixed

- The keyboard shortcuts overlay (F1) now finds a shortcut by its key, however
  it is written: `Ctrl+Shift+W`, `ctrl shift w`, `⌘⇧W` or `Strg+Umschalt+W`,
  including keys you rebound yourself (#6905).
- A search in the shortcuts overlay that finds nothing now says "No shortcut
  matches …" and offers to clear the search, instead of an empty table (#6905).

### Changed

- The shortcuts overlay no longer writes "Everywhere" under almost every
  action; it only says where an action works when it is limited (#6905).
