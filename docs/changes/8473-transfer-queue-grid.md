### Fixed

- Transfers panel: every row now shares one column grid, so progress bars,
  percents and statuses line up from row to row at every window size. A name
  takes room before its folder path and is cut in its middle, the way other
  lists cut names. Below 1000px the per-row speed and time left give way
  first; the footer still shows the queue's rate and time left. The compact
  transfer rows of the transfer view and the remote desktop files panel line
  up the same way (#8473).
- Transfers panel: the header counts a paused transfer as "paused", not
  "active". Failed rows, and pauses that wait on credentials, are listed first,
  so a failure is never hidden below "N more below". A failed row whose Retry
  won't help offers Remove first and "Retry anyway" after it, and a transfer
  you paused draws a neutral bar instead of an amber one (#8474).
