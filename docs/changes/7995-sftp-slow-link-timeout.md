### Fixed

- SFTP transfers: a download or upload over a slow link no longer fails with
  "transfer read failed: Timeout" while data is still arriving. Downloads
  below about 400 KiB/s failed every attempt. A transfer now fails only when it
  stops moving. Deploying the remote agent over a slow link no longer times out
  the same way (#7995).
