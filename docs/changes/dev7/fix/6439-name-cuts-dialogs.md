### Fixed

- Long names in dialogs, menus and file lists now lose their middle instead of
  their end, like the sidebars: the close-window and Open Connections dialogs,
  session restore, broadcast targets, an agent's running sessions, folder
  appearance, the connection path, shared credentials, plugins, the layout
  designer, tab group chips, the tab list, the command palette, quick connect
  suggestions, the file browser, transfers, bookmarks and remote-desktop
  clipboard files. A file keeps its extension (`quarterly…final.pdf`), and each
  shows its full name on hover (#6439).
- An HTTP monitor named by its URL keeps its domain and the last part of its
  path (`api…example.com/…/readiness`); in a narrow sidebar the path goes to a
  second line rather than losing them (#6439).
- An agent's long name that takes two lines is no longer cut on its first
  line: whole words stay there, and only the second line is cut, in its middle
  (#6439).
- The tab list no longer grows wider than the window with very long tab names
  (#6439).
