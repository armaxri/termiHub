### Changed

- Transfers panel: a finished row (done, failed or cancelled) drops its empty
  speed and time-left cells, so at the minimum window its name shows more and
  "failed after 3 tries" stays on one line beside its glyph (#8392).
- Transfers panel: "Retry failed" retries and counts only the failures a retry
  may fix. A row that says "Retry won't help" is left alone, and the button's
  tooltip says how many it skips (#8393).
- Transfers panel: a cancelled row's status and "Cancel all" show the stop
  square (#8393).
