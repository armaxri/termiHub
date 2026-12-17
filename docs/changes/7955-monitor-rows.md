### Fixed

- HTTP monitors: a monitor whose last check failed now says why on its row in
  the Network tools view, with **Edit…** and **Start**, the way a failed
  service does. Before, the row said only "Stopped, last check failed".
- HTTP monitors: the monitor page no longer lists every monitor a second time.
  The Network tools view is the one list; the open monitor's **Edit**,
  **Pause**, **Start**, **Stop** and **Delete** are above its checks.
- HTTP monitors: saving an edit now keeps the edited monitor's checks in view,
  with the form folded behind **New monitor**. Before, the page showed a blank
  New monitor form whose main button would add another monitor (#7955).
