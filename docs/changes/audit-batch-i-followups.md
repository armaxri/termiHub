### Fixed

- Remote agent sessions: when the agent does not take what you type — the
  session stopped taking input, or another computer took the session over —
  termiHub now shows "Input wasn't sent" with the reason, once, instead of
  dropping the keys without a word (#7345).
- Remote agents: while an agent reconnects, the actions it cannot do yet
  (delete, rename, new folder, permissions, kill a process, edit or delete a
  saved connection or folder) are disabled and say why, in the file browser,
  the process list and the Remote Agents list. A change that still fails
  reads "The agent is reconnecting …" instead of "Remote agent error" (#7346).
- Linux AppImage: a link opened from termiHub (About, release notes, a URL in
  the terminal, an HTTP share) no longer starts your browser with the
  AppImage's own library and theme settings (#7347).
