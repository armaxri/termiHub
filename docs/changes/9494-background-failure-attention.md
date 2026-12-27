### Changed

- Notifications: a failure or warning raised while termiHub's window is in the background now asks
  the OS for attention (the dock icon bounces, the taskbar button flashes), not only the bell in
  the status bar (#9494). This covers a monitor that goes down, a host low on disk or offline, an
  agent that could not reconnect, a failed service and a failed automation run. The terminal bell
  and these failures share one limit of one request every 30 seconds. Success and info
  notifications never ask.
