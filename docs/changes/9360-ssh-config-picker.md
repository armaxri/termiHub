### Fixed

- SSH: the two "Import from ~/.ssh/config" dialogs in the connection editor (Fill from
  ~/.ssh/config… beside Host, and the jump-host import) are now one picker (#9360). With more
  than eight hosts it has a search box that finds a host by alias, host name or user. A config
  that cannot be read now says why (for example a file without read permission or an
  unreadable `Include`) and offers Try again. Before, it said only "Could not read
  ~/.ssh/config." The empty list says which file was read and that `Include`d files count.
