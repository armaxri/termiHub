### Fixed

- **Save a copy…** in the file editor no longer replaces an existing file without asking. If the
  path you chose exists, you are asked to replace it or pick another path. The suggested path is
  now a copy name in your home folder (`~/.bashrc (copy)`), so it no longer points at your own
  `~/.bashrc`.
- The Save a copy dialog now shows its explanation: your current text, unsaved changes included,
  is written to a new file, and the opened file stays as it is.

### Changed

- **Save a copy…** is one flow with a choice of destination, on the remote host or on this
  computer, and it is in the editor toolbar for every file, not only for read-only ones. The
  read-only banner's **Download**, which saved the server's file without your edits, is gone;
  Save a copy on this computer writes your current text.
