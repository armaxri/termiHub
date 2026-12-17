### Added

- File browser: a file or folder whose name is not valid text (UTF-8) now copies between this
  computer (on Linux) and an agent under its exact name, in the transfer view, by paste and by
  upload or download of a folder. A large one runs in the Transfer Queue with progress, pause and
  resume, also on this computer. A copy onto macOS, Windows or a server reached over SFTP still
  skips such a name and says so (#7853).

<!-- system-test: tests/system/tests/test_file_browser_undecodable_name.py -->
