### Added

- Schedules: **Run now…** leads a schedule's menu. It asks once, then runs the schedule's
  automation on its targets right away, by the same unattended rules, so a new schedule can be
  checked without waiting for its next run. The History records it as your run. While a schedule
  runs, the menu's first item is **Stop**. **Duplicate** makes a switched-off copy that asks for
  the hosts again when it is first switched on. A schedule that cannot run, whose last run failed
  or that did not run now says why under its row, with the step that fixes it, as automation
  rows do (#9551).

<!-- system-test-gap: #9563 Run now/Stop/Duplicate need a real-app journey; covered by Rust manager tests, vitest and the gallery shot -->
