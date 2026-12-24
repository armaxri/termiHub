### Changed

- Terminal: the session-end and reconnect strips say why a connection failed the way the connect
  screen does (#8496): a one-line hint, with the technical error behind "Details". The strip for
  failed reconnect attempts offers the connect screen's Edit connection and Ping host / Look up
  host for the same failure, and so does the reconnect strip after an attempt failed. The failed
  strip says "Press Enter to retry", and Enter in the terminal retries. A reconnecting tab reads
  "Reconnecting" in the tab strip, as its strip does.
