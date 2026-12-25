### Changed

- Export connections ▸ With credentials: the file is now locked with an
  **export passphrase** that follows the same rules as the backup passphrase.
  It needs at least 12 characters and may not be your master password. The
  backend checks both, and the dialog shows the length and the strength meter
  while you type (#8646).
- The import dialog asks for the same "Export passphrase" the export dialog set,
  and a wrong one reads "Wrong export passphrase." (#8646).

### Fixed

- Export connections: the master-password clash shows under the passphrase
  field it is about, and the Export button shows "Exporting…" while the export
  runs (#8646).
