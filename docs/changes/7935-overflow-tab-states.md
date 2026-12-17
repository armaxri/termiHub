### Fixed

- Tabs: when the tab strip overflows, the "N more" button now shows the state mark of the tabs
  it hides, the worst one winning (failed, then ended, exited, taken over, connecting), so a
  background tab that dropped or failed is visible without opening the list (#7935). Its name
  and tooltip count them, e.g. "4 more tabs, 1 failed, 2 ended". The list's rows draw the same
  mark the tabs draw.
