### Fixed

- Toasts no longer overlap: a stack of toasts keeps a gap between each one at any window size,
  also after a dialog closes or the window is resized. Before, a toast that grew ran into the next
  one and their texts showed through each other (#6693).
- Cancelling the same connect again replaces its "Connect to … canceled." toast instead of
  stacking a second one with its own Retry (#6693).
- The "Closed N tabs" toast lists the tab names wherever it shows. In its one-line form above an
  open connection editor the names now follow the count on the same line, and tabs with the same
  name are told apart ("zsh, zsh (tab 2)") (#6693).
