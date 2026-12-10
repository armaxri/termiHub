### Fixed

- The embedded FTP server answers `SIZE` for a folder with `550` instead of a
  made-up size, so FTP clients no longer mistake a folder for a file (#6869).
- Remote desktop connects to FreeRDP-based servers (such as WSLg) that announce
  the combined window support level, instead of failing while the connection
  is set up (#6869).
