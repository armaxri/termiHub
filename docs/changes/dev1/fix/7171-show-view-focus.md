### Fixed

- Keyboard: "Show file browser" and the other "Show …" palette entries, the
  Services shortcut and Toggle sidebar now move focus into the view they show,
  so the next key goes to the view instead of the terminal. Running "Show …"
  for a view that already shows keeps it open and focuses it. Hiding the
  sidebar with Toggle sidebar returns focus to the terminal (#7171).
