### Fixed

- On Windows, a new file, folder or rename in a folder on this computer now refuses the names
  Windows can't hold, with the reason under the field: `< > : " | ? *`, a name ending with a dot or
  a space, and the device names CON, PRN, AUX, NUL, COM1–COM9 and LPT1–LPT9, with or without an
  extension and in any case. This applies in the File browser and in the local side of the transfer
  view. Remote folders keep their own rules (#8836).
