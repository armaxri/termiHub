### Changed

- System monitoring: the host-stats menu now leads with the monitor's state
  when it is not live (Stale, Reconnecting…, Paused, Offline with its reason,
  Monitoring unavailable), with Retry right under it where trying again helps.
  Frozen numbers are dimmed and its bars lose their amber and red tones, and
  Pause, Refresh and View processes are hidden while nothing is collected
  (#8334).

### Fixed

- System monitoring: offline numbers in the status bar are now dimmed like
  stale ones, and a full disk no longer stays amber after the connection is
  lost (#8335).
- System monitoring: a failed start now shows the failure glyph and a short
  reason ("Monitoring failed · sign-in refused") with Retry, instead of a bare
  "Monitor error" with the reason only on hover (#8336).
