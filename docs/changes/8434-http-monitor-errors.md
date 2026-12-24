### Changed

- Network: a failed HTTP monitor action now says which action failed ("The new monitor could not
  be saved", "The monitor could not be started", "… stopped", "… paused", "… resumed") instead of
  one "The monitor could not be changed" (#8434). It says in one plain sentence what to do, keeps
  the raw error behind Details and offers Retry, or Edit URL when the URL's host is not found. A
  failed save shows right above the form's buttons and scrolls into view, so it is seen in a small
  window. A failed stop, pause or resume shows under the open monitor's header, without a toast
  on top. Run on is now the monitor editor's first row, under its heading, as in every network
  tool.
