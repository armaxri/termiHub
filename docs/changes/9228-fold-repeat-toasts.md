### Fixed

- Notifications: the same notice raised again while it is still on screen now
  folds into that toast, marked "×N" like its Recent notifications row, instead
  of stacking identical copies. A screen reader hears it once (#9228).
- HTTP monitors: a monitor's down and recovered alerts no longer pop up as
  toasts while that monitor is on screen in the Network tools sidebar or the
  HTTP monitor page; they still go to Recent notifications (#9228).
