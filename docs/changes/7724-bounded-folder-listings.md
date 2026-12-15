### Fixed

- Remote agent: opening a folder with a very large number of entries (such as a mail or cache
  folder with tens of thousands of files) on an agent-hosted connection no longer drops the
  agent connection with every terminal and tunnel on it (#7724). A folder over 50,000 entries
  now shows "it has too many entries to list here" in place. Copying such a folder fails with
  that message instead of copying part of it.
- SFTP: listing a folder with many symbolic links, such as `/usr/lib` or `/etc/alternatives`, no
  longer blocks the session's other file operations while the link targets are looked up, and
  the lookups run several at a time. SFTP listings follow the same 50,000-entry limit.
