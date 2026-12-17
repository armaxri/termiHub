### Added

- Command palette: an **Open tabs** part lists every open tab of the window, in any panel or tab
  group, with where it is and its status (#7930). Choosing one shows its group, panel and tab and
  focuses it; a tab is found by its title or its connection's name. **Go to tab…** (unbound by
  default) opens the palette on the open tabs alone.

### Changed

- Command palette: choosing a saved connection that already has an open tab goes to that tab
  instead of opening a second session, and its row says where the tab is (#7930). `Alt+Enter` (or
  `Alt`+click) opens another session.

<!-- system-test-gap: #7942 needs a real-app palette run across panels and tab groups; covered by vitest and the commandPaletteOpenTabs visual spec -->
