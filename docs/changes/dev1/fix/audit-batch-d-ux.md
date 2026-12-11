### Fixed

- Favorites: opening or editing a favorite of an agent that is offline connects the agent the way
  every other "Connect agent" does. It unlocks the credential store, asks for the password, and a
  connect that fails says why with **Show agent**; before, nothing happened (#7307).
- Favorites: on a multi-selection, the row menu's favorite item reads "Add N to favorites" (or
  "Remove N from favorites" once all are starred) and acts on every selected connection (#7307).
- Agent setup: a setup tab whose setup failed, was cancelled or has an unknown outcome offers **Set
  up again**, which opens the setup dialog on the source, branch or file and service choice of the
  last run; the tab with the output stays. An installed agent that is already connecting or
  reconnecting says so instead of "ready to connect" (#7326).
- Bulk edit: a "(mixed)" field that was touched goes back to untouched with **Back to (mixed)**, and
  emptying a "(mixed)" username does the same instead of blocking Save (#7328).

### Added

- Favorites: each row has the tree's hover **Connect** button, before its star (#7307).
- Transfer view: with no remote connection open, the remote pane lists the saved connections it can
  browse; choosing one connects it and the pane pairs with it once it is up (#7328).
