### Fixed

- Network tools: starting a ping, traceroute, port scan or ping sweep right after stopping the
  previous one no longer lets the old run's late "finished" or error event end the new run. The new
  run's own early results are still kept (#6362).
