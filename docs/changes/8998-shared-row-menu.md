### Fixed

- Files: a row's menu in the transfer view's panes now matches the sidebar file browser's (#8998).
  Copy name and Copy path sit under one "Copy as text" row in both places, and a file or folder in
  the local pane offers "Reveal in Finder" ("Show in File Explorer" on Windows) like the sidebar
  does. Both menus now draw these rows from one shared implementation, so they stay alike.
