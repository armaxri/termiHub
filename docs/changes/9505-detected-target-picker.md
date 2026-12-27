### Changed

- Connection editor: the serial port, Docker container, Compose service and WSL
  distribution fields now share one picker. Pick from what termiHub found or type
  a value; one refresh button sits beside the field and one line under it says
  how many were found, that none were (and what to do), or why the list can't be
  read. The Docker list opens from the field instead of taking space under it,
  grouped by Compose project with stopped containers marked. WSL marks its
  default distribution and can refresh while distributions are listed, so one
  installed while the editor is open shows up (#9505).
