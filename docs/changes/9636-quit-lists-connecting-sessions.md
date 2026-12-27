### Fixed

- Quit and window close: a session that has just connected is always listed in the quit or close
  question (#9636). Before, a session in the moment between its connection finishing and its tab
  turning live could be left out of the list, and the quit or close ended it without naming it.
