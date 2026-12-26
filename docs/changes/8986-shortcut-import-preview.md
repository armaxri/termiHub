### Fixed

- Import shortcuts: when the file would change nothing, **Import** is greyed out and says
  "Nothing would change: …", like the backup and workspace previews, instead of showing an
  Undo toast for nothing. Import is a normal button, not a red one, because Undo follows, and
  the summary no longer opens with "0 custom bindings will be replaced." (#8986).
