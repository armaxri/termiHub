### Fixed

- Startup after a crash (#9369): with "Reopen last tabs on startup" set to Always, termiHub now asks before
  reopening the tabs that were open when it crashed, and says why, so a tab that caused the
  crash cannot repeat it on every start. The reopen prompt says the tabs closed in a crash
  even when crash notices are turned off. It now waits until the unlock or recovery dialog is
  closed, so only one startup dialog shows at a time.
