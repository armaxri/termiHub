### Security

- File transfers: copying or moving a folder from a server, container or
  agent host can no longer write outside the folder you chose. An entry whose
  name is not a safe file name here (`../../.zshrc`, `..\..\x.bat`, a name
  with a control character, or on Windows a reserved name such as `CON`) is
  skipped and listed in one error message, and a move keeps its source
  folder. Listings drop rows no real file can have, the Docker listing can no
  longer be tricked into showing made-up rows, and the backend refuses a
  download path that leaves its folder (#7293).
