### Added

- Serial connections have a **Local echo** switch (off by default) for devices that do not send
  back what they receive, such as AT-command modems and bootloaders: typed and pasted text shows in
  the terminal as it is sent, and Enter starts a new line. Leave it off for a device that echoes,
  or every character shows twice. The tab's serial menu (the "…" menu and the terminal context
  menu) has a **Local echo** row that switches it for the open tab (#7110).
- The serial menu has a **Line ending** submenu (CR, LF, CR+LF) that changes what Enter sends in
  the open tab at once. **Save the … line ending to the connection** keeps it, for a local
  connection or one saved on an agent. Both switches are also in the command palette (#7110).

### Fixed

- A connection's **Terminal ▸ Line ending** now applies to its tabs. Before, every tab sent the
  global default line ending (#7110).
