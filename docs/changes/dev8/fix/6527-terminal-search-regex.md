### Fixed

- Typing an incomplete regular expression (such as `(` or `[`) in the terminal search bar no
  longer crashes the panel; the bar now shows "Invalid pattern" until the pattern is complete
  (#6527).

### Changed

- The terminal search bar now pre-fills the selected terminal text when it opens, and otherwise
  keeps the last search for that tab (#6527).
