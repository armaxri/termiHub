### Added

- Transfer view: the remote connection picker now lists your saved connections too. It has
  two groups, **Open** (the tabs you can browse) and **Saved** (every saved connection that
  can browse files and is not open yet), and you can type to search both. Picking a saved
  connection connects it, with the same warnings as the sidebar, and the remote pane switches
  to it once it is up, even when another connection is already open (#9744).

<!-- system-test-gap: #9746 needs a real SSH server; covered by vitest and the remote picker visual check -->
