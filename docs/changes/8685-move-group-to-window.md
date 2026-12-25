### Added

- Multiple windows: a tab group's chip menu has **Move group to window**, and the tab menu has
  **Move all to window** for every tab of the panel. Both open a new window or pick another open
  one, and the moved tabs keep their sessions. A secondary window the move leaves empty closes.
  When only some tabs can move, the others stay and one message says how many, with Retry (#8685).

<!-- system-test: tests/system/tests/test_multi_window.py -->
