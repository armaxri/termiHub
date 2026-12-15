### Fixed

- Agent deploy: a damaged or unsigned entry in the local agent binary cache no longer blocks
  every deploy of that version (#7674). The entry is removed and the agent is taken from the app
  bundle or downloaded again. Copying the bundled agent into the cache is now atomic and skips
  caching when the checksum or signature file is missing, so an interrupted copy leaves no
  partial entry. When the system cache folder is unavailable, the cache now lives in a private
  per-user folder instead of the shared `/tmp/termihub`.
