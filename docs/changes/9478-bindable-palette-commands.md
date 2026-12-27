### Added

- Keyboard: every command palette command can now get a key. New connection…, Import
  from another tool…, Restore from backup…, each sidebar view, the network tools, the
  transfer view, Documentation, Release notes, Report a problem, Recent notifications
  and the palette's pickers (Browse files on…, Toggle favorite…, New service…, Move all
  tabs to window…) ship with no key. Settings → Keyboard lists them as "Not set" and
  finds them by the palette's words ("ssh" finds New connection…). A bound key runs the
  command from anywhere and shows on its palette row; a picker's key opens the palette
  on that picker (#9478).

<!-- system-test-gap: #9529 a real-app bridge test of binding and pressing a palette command's key; covered by vitest -->
