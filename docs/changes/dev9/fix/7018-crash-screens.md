### Fixed

- Crash screens now name what crashed ("The panel with 'prod-db' crashed", "The Connections
  sidebar crashed"), say what still works, and offer Copy error details (masked the same way as
  Export diagnostics; nothing is copied if masking fails), Report a problem and Export
  diagnostics next to Retry or Reload window. The stack sits behind "Show technical details",
  and after two failed retries the screen says the crash keeps happening (#7018).
- A crash in the sidebar, the Updates or About view, or a dialog now stays in that place instead
  of closing every terminal panel in the window (#7018).
