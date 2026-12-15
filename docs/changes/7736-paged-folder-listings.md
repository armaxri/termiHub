### Added

- Remote agent: folder listings can be read in pages (#7736). `connection.files.list` takes an
  optional `cursor` and `limit` and answers one page with the cursor of the next, so a folder
  with more than 50,000 entries can be listed in full over an agent without dropping the
  connection. Agents and desktops from before this change keep working: a request without
  paging still gets the whole folder in one reply.

### Changed

- SFTP: a folder listing now reads the folder one batch at a time on its own SFTP channel and
  stops once it has enough entries, instead of loading the whole folder first. A folder over the
  listing limit is refused sooner, and copying a folder on an SFTP server walks it page by page,
  so folders of any size copy in full.

<!-- system-test-gap: #7747 the desktop file browser does not page yet; agent, daemon and SFTP paging are covered by ssh_files_only_integration end to end -->
