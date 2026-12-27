### Added

- Status bar: a running automation now has its own chip, "1 automation running · step 2 of 3"
  or "2 automations running", in the waiting colour while a run waits for you. Its menu
  shows each run's terminal or stops it, offers the output of a step that runs a program on
  this computer, and opens the Automations view. It also shows in the top-right pill while
  the status bar is hidden, so a run that types into your hosts stays visible once its
  progress toast is hidden (#9552).

<!-- system-test-gap: #9567 real-app test of the chip's show/stop; covered by vitest and the automations visual gallery -->
