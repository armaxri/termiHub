### Fixed

- Connections: canceling a connect shows one toast (#8116). A connect canceled right after its
  connection's tab was closed no longer also brings back that tab's "Closed … · Reopen" toast
  next to "Connect to … canceled · Retry"; Retry starts the connection again. The Reopen toast
  stays for other closed tabs. This holds for every connect that can be canceled at a prompt, the
  unlock dialog or Abort, including the connection editor's Save and connect.
