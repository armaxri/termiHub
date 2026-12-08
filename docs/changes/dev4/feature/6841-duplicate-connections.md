### Added

- Connections can be copied and pasted between folders. **Copy** (row menu or Ctrl/Cmd+C)
  holds the connection or the selection, and **Paste** (a folder's or the tree's menu, or
  Ctrl/Cmd+V) adds copies of them to that folder under their own names (#6841).
- Ctrl/Cmd+D duplicates the focused connection, and **Duplicate** acts on the whole
  selection (#6841).

### Fixed

- A duplicated connection now appears right after the original, selected and focused,
  instead of at the end of its folder (#6841).
- A duplicated connection keeps the original's saved password and key passphrase instead of
  prompting for them on first connect. If the credential store is locked, a message says the
  password was not copied (#6841).
