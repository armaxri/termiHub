### Added

- Settings → Import & migration: **Export connections…**, **Export automations…** and **Export
  workspaces…** open a list of what goes into the file, in its folders, with everything ticked;
  untick what should stay out. Ticking an automation also ticks the automations it runs, and the
  list names any of those you leave out, with **Add them** to tick them again. A partial
  connection export takes only the folders its connections are in (#8203).

<!-- system-test: tests/system/tests/test_export_pick.py -->
