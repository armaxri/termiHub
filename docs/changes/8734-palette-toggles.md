### Changed

- Command palette: each toggle now says what Enter does right now, as the record
  command already did. "Pin tab" or "Unpin tab", "Log session output" or "Stop
  logging output", "Run automation…" or "Stop “Deploy” (50 % typed)", and
  "Start broadcasting to all terminals" (or "to this panel") or "Stop
  broadcasting input". The old names still find them (#8734).

### Fixed

- Broadcast input: the palette entry is unavailable without a terminal tab and
  says why, instead of closing the palette with a hint. Starting a broadcast
  from the palette or its key, when the last scope was a custom selection, now
  opens the scope dialog instead of broadcasting to all terminals (#8734).
- "Move tab to new window" from the palette and its key now moves every tab the
  tab menu can move (remote desktop, file editor and other tabs), not only
  terminal tabs (#8734).
