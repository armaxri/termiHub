### Fixed

- Remote agents: a connect started from an agent's row that fails is now said
  once, on the row. A toast appears only when the row is out of sight (the
  sidebar is hidden, shows another view, or the row is scrolled away), and it
  then offers the same step as a connect from the command palette: Retry, or
  "Sign in again…" after a rejected password or passphrase, with Show agent to
  go back to the row (#10133).
