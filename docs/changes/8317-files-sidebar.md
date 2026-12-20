### Changed

- File browser: dragging onto a folder the drop is refused on (the dragged
  folder itself, a folder below it, a read-only folder) now turns the drag
  chip into the refusal and its reason, such as "Can't move "projects" into
  itself", with the "no" sign, instead of still saying "Move …" (#8317).
- File browser: "Change owner" now shows who owns the entry now ("Now: arne
  (1001) / staff (20)") and, on this computer, takes a user or group name as
  well as a numeric ID. Over SSH it takes numeric IDs and says so (#8318).

### Fixed

- File browser: "Change permissions" on a file with an ACL (the `+` after its
  mode) says the file has extra access rules the dialog can't show, instead of
  claiming it could not read the permissions it shows. Disabled checkboxes, in
  this dialog and everywhere else, now look disabled (#8318).
- File browser: the paged folder's Retry draws the retry icon, not the "Load
  more" one. When the drives can't be read, the This PC menu says why and offers
  Try again (#8319).
