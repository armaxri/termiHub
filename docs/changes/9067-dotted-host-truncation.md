### Fixed

- A long host cut in its middle in a tight label (the Connections search's "Connect to …" button
  at the minimum sidebar width) keeps a readable start instead of a one-character stub (#9067).
  When the whole domain leaves too little room, the kept end gives way at a dot, `example.com` to
  `com`, so the label reads `ops@build…com`, never `o…example.com`.
