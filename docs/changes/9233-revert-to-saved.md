### Added

- File editor: **Revert to saved** in the editor's right-click menu and the command palette throws
  away unsaved edits and loads the saved file again in the same tab (#9233). Ctrl+Z / Cmd+Z brings
  the edits back. It is off, with the reason shown, while there is nothing to revert, while a
  remote file's connection is down, after the file was deleted or moved, and for a new file that
  was never saved. It has no default key; bind one under **Settings → Keyboard → File editor**.

<!-- system-test-gap: #9261 real-app palette revert + undo test; covered by FileEditor.revert-to-saved vitest -->
