### Fixed

- A file on this computer that you cannot write now opens with the **Read-only** badge and banner,
  as a remote one does, instead of saying nothing until Save fails. Save is disabled and the banner
  points to **Save a copy…**.
- The read-only banner names the same way to save as the toolbar, instead of saying a save would
  fail next to a button that saves with sudo.
- A failed save or reload no longer offers **Retry** next to a "Retry won't help…" reason.

### Changed

- The toolbar button for a read-only file on a connection with a shell is now **Save with sudo…**
  (was **Edit with sudo**); its tooltip names the host it saves on.
