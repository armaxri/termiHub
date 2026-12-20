### Changed

- Retry draws one glyph everywhere, the circling arrows the connect overlay's
  Retry already used: a crashed panel, a file that did not load or save,
  monitoring and its process list, a failed transfer, a service, Open
  connections, a remote desktop's file list, a file browser listing and a
  plugin that failed to start no longer draw a single turning arrow (#8270).
- Restart draws the counter-clockwise arrow everywhere, a service's and the
  app update's included, so it no longer looks like Retry (#8270).
