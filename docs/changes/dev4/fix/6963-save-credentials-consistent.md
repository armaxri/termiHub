### Fixed

- "Save credentials" now means one thing for every saved connection: a saved password or key
  passphrase is used only while the box is on (#6963). A passphrase saved from the connect prompt
  is read on the next connect instead of being asked for again, the prompt's Save box starts as the
  connection's own setting, and saving the prompt's secret turns the connection's box on.
- Turning "Save credentials" off and saving the connection now removes its saved password or
  passphrase, so termiHub asks on every connect (#6963). Connections that already had a saved
  secret without the box are switched on once, so nobody is asked again after the update.
