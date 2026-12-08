### Added

- Recent notifications: a bell in the status bar (and "Recent notifications" in
  the command palette) opens the last 50 notifications of this session, newest
  first, with when each came and its Retry or Undo while that still stands. The
  bell shows how many arrived while termiHub was in the background. The list is
  kept in memory only and starts empty after a restart (#6904).

### Fixed

- A notification with a button (Retry, Undo, Reopen, Switch on) now stays at
  least 10 seconds instead of 4, and its timer pauses while keyboard focus is on
  it, not only under the pointer (#6904).
