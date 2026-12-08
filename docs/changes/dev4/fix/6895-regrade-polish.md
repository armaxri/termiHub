### Fixed

- Tabs: an IP address in a network tool tab's title shows every dot; the first one no
  longer looked missing (`192168.1.10`) (#6895).
- Connections: dragging a folder onto a place it cannot go (itself, a subfolder, or beside
  a folder with the same name) now says why in the drag preview, before you let go (#6895).
- Connections: an empty collapsed folder no longer shows a "0" count (#6895).
- Network tools: the latency chart's legend names its values, such as
  "Elapsed: 150 s · Response time: 12ms", instead of a bare "t: 150" (#6895).
