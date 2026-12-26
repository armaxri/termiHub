### Fixed

- Connection editor: a failed Test is headed exactly like the connect screen (#9118). A busy serial
  port says "/dev/ttyUSB1 is in use", one the system will not open says "No permission to open
  /dev/ttyS0", and a missing one says "Serial port not found", instead of "Connection failed". A
  local shell, WSL or container shell that could not start says "Couldn't start the shell".
