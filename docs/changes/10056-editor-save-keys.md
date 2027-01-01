### Changed

- Editors: Cmd+S on macOS and Ctrl+S on Windows and Linux now run Save in the
  connection, tunnel, file server and workspace editors, from any field. It is
  always Save, never Save and connect or Save and start. The key follows the file
  editor's Save key if you rebind it, the Save button's tooltip shows it, and while
  Save cannot save yet the key says what is still needed, as a click does (#10061).

### Fixed

- Connection editor: Enter in a jump-host field (host, username, password, port)
  now saves, as it does from every other field. A `user@host:port` typed into the
  hop's host is split before the save (#10056).
