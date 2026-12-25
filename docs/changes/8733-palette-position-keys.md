### Changed

- Command palette: it opens near the top of the window, so the search field no
  longer jumps while typing narrows the list. Esc in a sub-picker opened from
  the list goes back to the list (shown as "Esc" by the back button); Esc in
  "Go to tab…" opened by its key still closes the palette (#8733).

### Fixed

- Command palette: the highlight starts on the first result Enter can act on,
  not on a command that cannot run here or on the tab you are already on. That
  tab now comes after other equally good tabs. A command's hidden search words
  no longer match by scattered letters, so "newer" no longer lists "Restore
  from backup…" (#8733).
