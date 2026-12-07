### Added

- Settings ▸ Terminal ▸ "Copy text when it is selected": selected terminal text is copied to the
  clipboard when the mouse button is released and stays selected (#6755).
- Settings ▸ Terminal ▸ "Paste with middle-click": a middle-click in the terminal pastes. On Linux
  it pastes the primary selection, or the clipboard when there is none; elsewhere the clipboard.
  The paste goes through the usual paste confirmations, and a program with mouse reporting on
  (vim, tmux with mouse support) gets the click instead. Middle-click on a tab still closes it
  (#6755).
- Both are on by default on Linux and off on macOS and Windows (#6755).
