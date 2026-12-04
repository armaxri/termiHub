### Fixed

- File servers: a server now shows that nobody is connected the moment the last
  client leaves, so stopping a TFTP share right after a download no longer asks
  "Someone is connected" (#6429).
- TFTP server: a client that cancels a transfer ends it at once instead of still
  counting as connected for about 25 seconds, and a cancelled upload is no longer
  kept as if it had finished (#6429).
