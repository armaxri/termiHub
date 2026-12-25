### Fixed

- Remote agents: when an update's new version does not start (rolled back or
  installed but not starting), reports another version, or is refused, the
  Update agent dialog now closes instead of offering an Update that fails the
  same way. Its notification offers "Set up agent…", the step it names, as the
  refused update strip does; "Export diagnostics…" stays beside it where the
  agent's log helps. A full disk and an unexplained failure keep the dialog
  open so Update can try again (#8521).
- Remote agents and plugins: updates draw one glyph, the circled up arrow, on
  the agent row, its version badge, the update strip, the Update agent dialog
  and a plugin's update notice (#8521).
