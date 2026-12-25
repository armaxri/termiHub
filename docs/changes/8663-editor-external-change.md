### Fixed

- A Save in the file editor no longer writes over a local file that changed on disk while the
  "changed on disk" banner is up. Local and remote files follow one rule: the Save asks first,
  with **Overwrite**, **Reload** and **Compare**. A Save, Ctrl+S or Save and close that cannot
  write now says why instead of doing nothing.
- A reload that cannot read the file shows "Couldn't reload <file>" with the reason and **Retry**,
  instead of only writing to the log.
- An open file that was deleted or moved is now reported, with **Save to recreate it**, **Save a
  copy…** and **Close tab**. A Save asks before it re-creates the file.
- **Reload** after an outside change can be undone: Ctrl+Z / Cmd+Z brings your edits back.
- A remote file's banner says it changed on the host, not "on disk".

### Changed

- The changed-file banner has one dismiss, **Keep my changes**; the duplicate X is gone.

### Added

- **Compare** in the changed-file banner and in the Save question shows the other version next to
  your text in a side-by-side diff.

<!-- system-test-gap: #8673 the watcher-to-banner flow is covered by vitest and the visual gallery; the real-app test is filed -->
