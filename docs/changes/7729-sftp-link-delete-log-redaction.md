### Fixed

- SFTP: deleting a symbolic link to a folder, or a link whose target is gone,
  now removes the link itself and leaves the folder it points at untouched.
  Before, the delete failed with an error (#7729).

### Security

- Agent: the agent's debug log no longer records the contents of files that are
  read or written through it. It logs the path and byte count instead, and cuts
  any logged line at 4 KiB (#7729).
