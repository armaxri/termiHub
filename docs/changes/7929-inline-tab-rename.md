### Changed

- Tabs and tab-group chips now rename in place, like every other named item (#7929): press
  <kbd>F2</kbd> on the focused tab or chip, double-click it or choose **Rename** in its menu (the
  item now shows F2). <kbd>Enter</kbd> or clicking elsewhere saves and <kbd>Escape</kbd> cancels.
  The "Rename tab" dialog, which a tab group used too, is gone; only a zoomed tab, which has no tab
  strip, still renames in a small dialog.
- Clearing a tab's name restores its own name (the connection's), and clearing a group's name
  restores "Group N", instead of doing nothing (#7929).
