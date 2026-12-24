### Fixed

- Remote editor: a save that fails because the connection was lost now offers
  "Reconnect and retry", the same action a failed open offers. It reconnects
  the session, then saves your text once the connection is back. Your unsaved
  text is kept the whole time. A failure that Retry cannot fix still shows plain
  Retry with the "Retry won't help…" hint (#8391).
