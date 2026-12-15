### Fixed

- Broadcast input: a source terminal's automatic replies to terminal queries (cursor position,
  device attributes, colours) and its focus reports are no longer typed into every target
  session. Only what the user types is broadcast; the replies go to the source session only, so
  targets no longer show stray text such as `12;1R` at their prompt.
