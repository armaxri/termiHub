### Fixed

- Keyboard and screen readers: <kbd>F6</kbd> now visits the Transfers panel and the bottom
  notices (crash-report banners) after the terminal area while they show, and lands on a failed
  transfer's Retry first. The panel is a named "Transfers" region with its rows as a list, and a
  showing banner is a named "Notices" region (#6596).
- Transfers panel: running transfers are listed above queued, failed and finished ones, so a
  failed row can no longer push the transfer still moving, and its Pause and Cancel, out of view
  in a small window. The footer says how many rows are below the fold (#6599).
