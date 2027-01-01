### Fixed

- File browser: starting a download or upload over SSH no longer holds up browsing. On a busy
  server, each new transfer channel can take seconds to start, and folder listings and other
  transfers used to wait for it. Several downloads at once, or a folder download, were slow
  on a busy Windows host because of this (#10039).
