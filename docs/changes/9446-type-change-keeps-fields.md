### Fixed

- Connection editor: changing Type no longer empties the form. Host, port,
  username, key path, the jump hosts and the other fields both types share
  carry over; a port left at the old type's default follows the new type.
  Switching back to a type restores what was typed there, passwords included
  (kept in memory only). Editing a saved connection, a line under Type names
  the fields the new type drops and won't save (#9446).
- Screen readers now announce the connection editor's tabs as "Connection
  editor pages", not "Settings categories" (#9446).
