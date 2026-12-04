### Fixed

- Opening a run in the History scrolls it so its name is on top; when its
  details are taller than the list, the name stays pinned while they scroll
  (#6448).
- An automation that cannot run no longer says so three times in a narrow
  sidebar: its trigger line names the triggers ("Triggers on, start nothing ·
  Hotkey F9") and their switch shows a muted on state (#6448).
- A schedule's cadence that moves to its own line no longer starts with "·"
  (#6448).
- With the History or Schedules open, the automation row cut by the list's end
  fades out over two lines (#6448).

### Changed

- The closed History also counts the runs that failed since it was last open:
  "Last: Completed · 12:01 · 1 failed" (#6448).
