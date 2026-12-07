### Fixed

- Screen readers: with split panes, each pane is now announced by name
  ("Pane 2 of 3", marked current when it is the active one), each pane's session
  tabs are a list named for the pane ("Sessions in pane 2"), every session tab
  is linked to the content it shows, a terminal's input is named after its
  session ("Terminal: prod-db", updated on rename) and the split resize handles
  are named ("Resize pane 1 and pane 2"). A single pane sounds as before (#6594).
