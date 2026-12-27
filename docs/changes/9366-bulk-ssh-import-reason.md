### Fixed

- SSH: Settings ▸ Import & Migration's "Import from ~/.ssh/config" now says why a config
  could not be read (for example a file without read permission or an unreadable `Include`)
  and offers Try again, the same failure state as the connection editor's host picker
  (#9366). Before, it said only "Could not read ~/.ssh/config." Its empty list also says which
  file was read and that `Include`d files count.
