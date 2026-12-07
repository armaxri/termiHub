### Fixed

- Connection failure screen: a Docker container that does not exist and a
  serial port that is not found now name themselves ("Container not found",
  "Serial port not found") and lead with one plain hint. The raw error text
  moved behind Details, like the other Docker failures. The container hint
  names the container and no longer says "is running" (#6631).
