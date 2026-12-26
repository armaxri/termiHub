### Fixed

- Accessibility: more menu entries that are off now say why and stay
  reachable with the arrow keys. This covers an agent's saved connections
  and folders while the agent reconnects, the transfer view's row and pane
  menus while the session is down, an agent that needs an update or is
  still being set up, a plugin whose manifest is invalid, the activity
  bar's views that can't be hidden, file actions on names that are not
  valid text, terminal Paste and Split while they are refused, the editor's
  encoding and line-ending choices for a read-only file, Update workspace
  when nothing changed, and the file browser's "…" entries that are off.
  Before, the arrow keys skipped them, so the reason was never shown or
  spoken (#9283).
