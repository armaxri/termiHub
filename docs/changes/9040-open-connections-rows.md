### Fixed

- Open connections: service rows now share one grid, so the fix, Activity and
  Stop (or Retry) line up from row to row. On a row whose agent is offline,
  "Connect agent" is the bordered button and "Stop when back" is quiet. A
  failing row's reason is the line under its name, before its address and
  traffic, so it is no longer cut off at 800x600. The Error chip carries the
  crossed octagon its row shows (#9040).
- Stop all lists the services it cuts off in the same rows as the Quit dialog
  (kind glyph, name, where it runs, address and state) instead of a plain
  bullet list (#9040).
