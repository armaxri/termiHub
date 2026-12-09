### Fixed

- Settings search finds a setting when the words you type appear anywhere in
  its name, description or keywords, in any order: "dark theme", "terminal
  colors" and "reset settings" now find Theme and Reset all settings. The
  command palette's settings results match the same way (#7139).
- Settings search lists keyboard-shortcut actions such as "Toggle sidebar" or
  "Split right" with their keys; choosing one opens Settings ▸ Keyboard
  filtered to that action. The Keyboard page's own search matches every word
  too (#7139).
- Settings search knows more common words: dark mode, color scheme, ANSI,
  density, compact, rebind, conflict and reset shortcuts (#7139).
- A Settings search that finds nothing offers next steps: clear the search,
  browse the keyboard shortcuts, or open the command palette (#7139).
