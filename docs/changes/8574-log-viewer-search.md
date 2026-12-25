### Changed

- Log Viewer search: the part of each entry the search matched is highlighted,
  the same as in every other search. When the search matches nothing, the Log
  Viewer says `No log entries match “<query>”.` and offers **Clear search**,
  which keeps the level filters; **Show all levels** is a separate button that
  turns every level back on and keeps the search. <kbd>Cmd</kbd>+<kbd>F</kbd> /
  <kbd>Ctrl</kbd>+<kbd>F</kbd> anywhere in the Log Viewer focuses its search,
  and <kbd>Esc</kbd> in the field clears it (#8574).
