### Fixed

- Connections: canceled connects no longer stack their toasts (#8058). Closing an unlock dialog
  that several connects wait on, or canceling one connect while an earlier cancel's toast is still
  up, now leaves one "Connect to … canceled." toast, for the latest cancel, instead of one per
  connect. Connection errors still show as before.
