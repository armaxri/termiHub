### Fixed

- Terminal: copy and paste no longer fail silently. Cmd/Ctrl+C and the menu's Copy show
  "Couldn't copy selection" when the clipboard write fails, as copy on select already did.
  Copy all confirms with "Copied N lines", says "Nothing to copy" for an empty terminal and
  reports a failed copy. Paste says "Couldn't read the clipboard" when the clipboard can't be
  read, and "The clipboard holds no text to paste" when it holds an image or files (#8833).
