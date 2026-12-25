### Changed

- **New file**, **New folder** and **Rename** now use one name field everywhere: an inline row in
  the file list, in the File browser and in both sides of the transfer view. The transfer view no
  longer opens a dialog to name a new folder (#8803).

### Fixed

- The File browser now checks a name before it creates or renames anything, as the transfer view
  does: a name with `/` or `\`, `.` or `..`, or a name the folder already holds is refused under the
  field. New folder now refuses an existing name too, and a rename onto an existing name is refused
  the same way in both places (#8803).
- When a new file or folder can't be created, the name field stays open on what you typed and says
  why, instead of closing and showing a message (#8803).
