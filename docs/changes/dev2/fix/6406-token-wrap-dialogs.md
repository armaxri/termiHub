### Fixed

- Dialogs, settings and editors: long paths, hosts and names no longer break at an arbitrary
  letter. They wrap only after `/ \ - _ . : @` in the recording preview and bar, the spawn picker's
  folder, a script step's source file, the tunnel diagram's host names, the service editor's title
  and address, the restore and "switched off" lists, schedules, run confirmations, the unlock
  dialog, diagnostics, the waiting-run bar, the file server's transfers, the close-window dialog
  and the terminal's session-ended banner (#6406).
