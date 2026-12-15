### Fixed

- On macOS and Linux, closing a plugin session now closes the network
  connections the plugin opened through termiHub, as it already did on
  Windows. A plugin can no longer keep a connection after reporting it
  closed, so it cannot hold more connections than its `maxConnections`
  limit.
