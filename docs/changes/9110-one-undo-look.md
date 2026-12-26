### Fixed

- Toasts: Undo looks the same everywhere. The connection import result is now
  an undo offer like a delete: the neutral info glyph instead of the green
  check, one grey Undo button, and "Show" as the link under the message. Before,
  its Undo was a blue primary button at the right (#9110).
- Toasts: buttons that lead somewhere ("Show in folder" on a saved session log,
  the VS Code edit's "Reveal in Finder", "Export diagnostics" after a failed
  agent update, "Review…" after a workspace import) are now the link under the
  message, not a ghost button that looks like "dismiss" (#9110).
