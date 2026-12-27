### Fixed

- Reopen prompt after an unlock or recovery (#9378): when the prompt had to wait for the unlock
  or recovery dialog, it now builds its tab list after that dialog closes, from the connections
  that actually loaded. A tab whose connection is gone after a reset says "connection deleted"
  and starts unticked, instead of failing when reopened.
