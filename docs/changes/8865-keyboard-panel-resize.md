### Added

- Split views: **Grow panel width**, **Shrink panel width**, **Grow panel height** and
  **Shrink panel height** resize the active panel from the keyboard in 24 px steps,
  never below the panel's minimum size, even while a terminal has focus. They are in
  the command palette and on macOS on `Cmd+Ctrl+<Arrow>`; on Windows and Linux they
  ship unbound, so bind them in Settings → Keyboard. A screen reader hears the
  panel's new share (#8865).

<!-- system-test: tests/system/tests/test_split_views.py -->
