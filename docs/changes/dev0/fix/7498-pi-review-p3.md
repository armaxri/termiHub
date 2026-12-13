### Fixed

- Focus rings show only for keyboard focus: clicking an activity-bar item or
  closing a tab with the mouse no longer leaves a ring on the control that took
  focus. The next key press brings the rings back.
- A remote agent's session rows carry their tab's status mark: a session whose
  tab waits for its serial device spins on its row too, and the mark's tooltip
  says the state and that the session is open in a tab. It replaces the
  unexplained window icon.
- The status bar's background-session chip reads "1 background session" (or
  "N background sessions") instead of "1 in background", which was wrong while
  that session was the front tab. Its tooltip lists the sessions by name.
