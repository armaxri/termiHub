### Fixed

- Network tools: a tool tab now marks its run on the tab and in the tab list:
  running, failed, or done. A run that finishes in a background tab keeps its
  done mark until the tab is shown, so a result is noticed. A ping without a
  count says "Pinging … until stopped" beside Stop, so an endless ping no longer
  runs unseen (#7088).
