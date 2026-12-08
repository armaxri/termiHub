### Added

- Terminal: while you are scrolled up and new output arrives, a **Latest output** pill at the
  bottom-right of the terminal says how many new lines arrived. Click it, press `Cmd+End`
  (macOS) / `Ctrl+Shift+End` (Windows, Linux), or run **Scroll to latest output** from the
  command palette to jump back to the bottom. The pill hides at the bottom and never takes the
  keyboard focus from the terminal; with screen reader mode on, "New output below" is announced
  once each time you scroll up (#6752).
