### Fixed

- Terminal: hovering a link or file path now shows the app's own tooltip with where it goes and
  the key that opens it (Cmd+click or Ctrl+click), also on macOS, where the system tooltip often
  never appeared. It waits the usual tooltip delay, closes when the pointer leaves or the terminal
  scrolls, and never takes the keyboard from the terminal. The exit-code marks, the automation
  badge (now reachable by keyboard and pressed with Enter or Space), Reconnect on the session-end
  banner, the reconnect strip, the copy buttons on a failed connect and the tab colour swatches use
  the same tooltip. Waiting for a serial device keeps the agent's raw reason under a collapsed
  Details instead of hiding it, and the Local echo menu row says what it does under its name
  (#9861).
