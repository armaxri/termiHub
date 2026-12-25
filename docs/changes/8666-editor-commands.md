### Changed

- File editor: Save, Find in file, Replace in file and Go to line are app
  commands. The command palette lists them while an editor tab is active, the
  shortcuts overlay and Settings → Keyboard show them under **File editor**, and
  each key can be rebound there (Save was fixed to Cmd/Ctrl+S before). The keys
  work only inside the editor, so a terminal keeps Ctrl+S, Ctrl+F, Ctrl+H and
  Ctrl+G (#8666).
- File editor: right-clicking opens the app's menu (Cut, Copy, Paste, Select
  all, Find…, Replace…, Go to line…, Save) instead of Monaco's, and Monaco's own
  command palette (F1) is gone, so the app's palette is the only one. F1 in the
  editor now shows the keyboard shortcuts (#8666).

### Fixed

- User guide: replace in the file editor is Cmd+Option+F on macOS, not Ctrl+H;
  the guide now gives the macOS and the Windows/Linux keys (#8666).
