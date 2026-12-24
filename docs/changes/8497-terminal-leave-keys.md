### Added

- Terminal: a focused terminal now says how to leave it. A screen reader hears the leave keys each
  time a terminal takes focus ("Press Ctrl+F6 to move to the next area, Ctrl+Shift+F6 to go back.";
  Cmd on macOS). The first time in a session that a terminal takes focus from the keyboard, a small
  chip in its top-right corner shows "Ctrl+F6 leaves the terminal" until the terminal loses focus or
  a few seconds pass. Both name the current key after a rebinding (#8497).

<!-- system-test-gap: #8513 real-app check of the leave-keys description and the first-focus chip -->
