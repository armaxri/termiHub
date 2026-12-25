### Changed

- SSH keys: "Copy public key" now works and reads the same everywhere it is
  offered: under the Key path field, in Generate new SSH key, in Install key on
  server and after a rejected key sign-in. A copy says "Public key copied. Add it
  to the server's ~/.ssh/authorized_keys." and a failed copy says "Couldn't copy
  the public key" followed by the reason (#8650).
