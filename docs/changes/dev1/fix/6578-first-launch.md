### Changed

- The first launch has one obvious first step (#6578). An empty window with no saved connections
  welcomes with "Start with a connection", says what termiHub is for and offers one primary
  button, **New connection**; **New terminal** and **Restore from backup…** sit beside it.
- The start screen offers what another tool left on this computer: "Import from MobaXterm…" when a
  MobaXterm configuration is found and "Import 12 hosts from ~/.ssh/config…" when
  `~/.ssh/config` has hosts. With nothing found it links to Settings ▸ Import & migration ▸ From
  another tool.
- The Connections sidebar's first-run card says what a connection can be (SSH, serial, Telnet,
  local shell) and has an "Import from another tool…" link. While the start screen shows, its
  New connection button is secondary, so there is one primary on screen.
- The "Add to Finder/Explorer" offer waits until at least one connection is saved, so it no longer
  covers the start screen's buttons on a first launch (#6578).
