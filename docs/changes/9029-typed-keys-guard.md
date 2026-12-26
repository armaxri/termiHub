### Fixed

- Automations: a typed-keys automation run on one terminal no longer types into
  a tab that is reconnecting, still connecting, ended or taken over by another
  window or termiHub. It uses the same connected-terminal check as every other
  run and checks again before each part it types, so a run never reports
  success for input that was dropped (#9029).
- Automations: a run refused because its terminal is not connected now says
  the terminal's state in its tab's words ("Bash 2 is not connected:
  Reconnecting.") and offers what gets it back: Show, Reclaim, Reconnect,
  Restart or Start new shell, plus **Run on…** for another terminal. The run
  picker's "This terminal" hint uses the same words (#9029).
