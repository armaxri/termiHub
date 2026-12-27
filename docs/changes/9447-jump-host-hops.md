### Fixed

- Connection editor: jump-host hops can now be reordered. Each hop's card has Move up and Move
  down buttons, and Ctrl+Shift+↑/↓ (⌘⇧↑/↓ on macOS) moves the hop from a button in its card, so a
  hop in the wrong place no longer has to be removed and typed again (#9447). **Remove** offers
  **Undo**, which puts the hop back with every field, a typed password included. Removing a middle
  hop no longer moves the later hop's field state onto the wrong card. The section's buttons
  ("Fill chain from ~/.ssh/config…", "Add another hop", Remove and the OpenSSH help) now look
  like the rest of the editor: the chain import matches "Fill from ~/.ssh/config…" beside Host.
