### Added

- The tab context menu has **Move to panel ▸**, which moves a tab into
  another open panel without dragging. The panels are listed by where they
  sit, with the tab each one shows (#6750).
- New commands **Move tab to panel left / right / above / below** and
  **Merge panels**. On macOS the move commands are bound to
  Cmd+Alt+Shift+Arrow; on Windows/Linux they ship unbound. Merge panels is
  also in the terminal toolbar's "…" menu (#6750).

### Changed

- Closing a split panel that holds sessions or unsaved editors now offers
  **Merge into …** as the main choice, which moves its tabs into the
  neighbouring panel and keeps every session. Closing and ending the
  sessions is the second choice (#6750).
