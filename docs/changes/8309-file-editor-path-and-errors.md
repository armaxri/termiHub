### Fixed

- File editor: the toolbar shows the file's path as it is, with its leading
  `/` and no trailing one (`/etc/x.conf`, not `etc/x.conf/`). A long path is
  cut in its middle so the file name stays visible (#8309).
- File editor: a file you may not read now says "you don't have read access"
  instead of "write access", and a permission failure says that Retry won't
  help until the permissions allow it. Opening such a file makes Close tab the
  main action instead of Retry (#8313).

### Changed

- File editor: when an editor's connection has dropped, its banner offers
  Reconnect, and a file that could not open because the connection was lost
  offers "Reconnect and retry", which opens the file once the connection is
  back (#8314).
