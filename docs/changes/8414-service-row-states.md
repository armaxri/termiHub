### Changed

- Services: a row now says its state at rest. Starting, Reconnecting and Stopping each show their
  word beside the spinner, a stop that waits for its agent shows "Pending", and a stopped service
  that starts by itself shows "Auto". A running tunnel whose target refuses connections, or a
  chained tunnel that does not work on this computer, draws the warning triangle instead of the
  green dot, in its row and in its tab (#8414).
