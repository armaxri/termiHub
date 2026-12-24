### Added

- Tabs: a terminal tab that is not shown now shows when its terminal printed new output (a small,
  calm dot beside its name) or rang the bell (a ringing bell, the stronger mark). termiHub had no
  bell handling before. The mark is also in the tab's accessible name ("build, New output"), in
  the tab list behind **N more**, whose button counts it, and in the command palette's open tabs.
  It goes once you show the tab, and a compact pinned tab keeps it in view. A bell in a tab that is
  not shown is announced politely to screen readers, at most once every 30 seconds per tab.
  **Settings ▸ Terminal ▸ Mark background tabs with new output** switches the output dot off; the
  bell mark always shows (#8360).

<!-- system-test: tests/system/tests/test_background_tab_activity.py -->
