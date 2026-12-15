### Fixed

- Updates: checking for updates, reading the update information and downloading an update no
  longer hang forever when the connection goes silent (#7670). The check gives up after 30
  seconds, and a download stops once no data has arrived for a minute, with a clear "the update
  server stopped responding" message and a Retry. Slow downloads that keep making progress
  still finish.
