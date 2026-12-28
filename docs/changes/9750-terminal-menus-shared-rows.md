### Changed

- Terminal tab menu and right-click menu: broadcast, session logging and
  recording now read the same as in the toolbar's "…" menu and the command
  palette, and show their keys there too: "Start broadcasting input…" and
  "Stop broadcasting input" (was "Broadcast input…" and "Stop broadcast"),
  the "Log session output" check row, and "Start recording in “tab”" or
  "Stop recording" (#9750).
- Logging and recording can now be started from a terminal's tab menu and
  right-click menu, and act on that terminal; the toolbar's "…" menu keeps
  acting on the active terminal. Broadcast, logging and recording share one
  "Session ▸" row there, so the menus still fit the smallest window (#9750).
- Terminal right-click menu: "Merge panel" follows Split right and Split down
  while the window is split (#9750).
