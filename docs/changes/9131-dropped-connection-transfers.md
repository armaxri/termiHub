### Fixed

- File transfers: when the connection drops mid-transfer, the row says so
  ("Connection lost, retrying (2 of 3)…", amber) instead of freezing silently.
  If the session itself dropped, its transfers wait, paused, for it to
  reconnect ("Waiting for build.example.com to reconnect") and resume from
  where they stopped once it is back, whether it reconnects by itself or you
  press Reconnect. They fail with a clear reason only when the session is
  given up. The file browser's and the transfer view's lost-link line name
  the transfers that wait (#9131).
