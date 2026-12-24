### Added

- Terminal: a bell (BEL) in the tab you are looking at now flashes the terminal's edge once, in the
  bell mark's color, with a still one-second outline instead when motion is reduced. Before, it did
  nothing there. If termiHub's window is in the background, the dock or taskbar marks it too.
  Repeated bells flash at most once a second and mark the window at most once every 30 seconds.
  **Settings ▸ Terminal ▸ Bell** chooses **Visual** (the default) or **Off**; a tab that is not
  shown still gets its bell mark (#8495).

<!-- system-test: tests/system/tests/test_background_tab_activity.py -->
