### Fixed

- Transfers: the Transfers panel header, the status-bar item and the file browser's transfer line
  now count and name transfers the same way (#9405). A paused transfer reads "paused" and one that
  waits for its connection to come back reads "waiting for reconnect" (or "waiting" when it waits
  on credentials), in amber, instead of being counted as "transferring" or "in progress". All
  three say "transferring" for moving transfers and "done" for finished ones; the status bar and
  the file browser show the short form, which leaves out the finished counts while anything runs.
