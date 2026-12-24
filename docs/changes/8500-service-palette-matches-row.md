### Fixed

- Command palette: typing what kind a service is ("tunnel", "file server",
  "SOCKS proxy", "FTP") now finds your own services, not only the ways to
  make a new one. A service's run entry is the same as its row's hover
  action: a service that failed on a taken port offers "Use 8081: Docs"
  instead of a Retry that would fail again, and Retry shows only where its
  row offers it. A chained hop is named after its parent ("Shop database
  (hop on this computer)") and draws the link glyph its row draws (#8500).
