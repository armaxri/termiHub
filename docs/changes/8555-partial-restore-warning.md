### Fixed

- Session restore: when some tabs could not reconnect at startup, the
  "Restored 3 of 5 tabs — 2 could not reconnect" notice is now a warning that
  stays until you dismiss it, and is kept in Recent notifications. It names the
  tabs that failed, lists each with its reason under Details, and offers
  "Reconnect failed tabs" when they can be retried, otherwise "Show tab". Before,
  it was an info notice that disappeared after a few seconds without saying
  which tabs failed (#8555).
