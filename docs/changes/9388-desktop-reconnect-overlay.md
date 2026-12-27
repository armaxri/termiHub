### Fixed

- Remote desktop: while a dropped RDP or VNC tab reconnects, it now shows what a terminal's
  reconnect strip shows (#9388). It counts down to the next attempt instead of reading
  "0s elapsed", says why the last attempt failed (with Details), and offers Retry now, Stop
  reconnecting and Edit connection.
