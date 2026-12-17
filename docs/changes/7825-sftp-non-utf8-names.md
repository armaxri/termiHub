### Added

- File browser: over SSH (SFTP), a file or folder whose name is not valid text (UTF-8) is now
  marked like a local one and can be opened, edited, downloaded, copied, moved, renamed and
  deleted. termiHub acts on it by its exact name, never on another file whose name looks the
  same (#7825).

<!-- system-test: tests/system/tests/test_sftp_undecodable_name_live.py -->
