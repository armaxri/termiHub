### Changed

- Network tools: HTTP monitor rows mark their state the way service rows do (#9039). An up monitor
  shows the green running dot, a monitor you stopped shows no mark, and the first check, a start
  and a stop each say their own word ("Checking", "Starting", "Stopping") beside the spinner
  instead of one bare spinner. A stop that waits for an offline agent says "Pending". An overdue
  monitor says since when it has not checked under its row ("No check since 14:20."), in the
  warning tone, instead of only in the tooltip.
