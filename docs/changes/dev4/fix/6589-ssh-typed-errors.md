### Fixed

- SSH failures that used to land on a generic "Connection failed" screen now
  say what went wrong: "The SSH key file can't be read" (with a copyable
  `ssh-keygen -p` command for the configured key), "termiHub and the server
  share no SSH algorithm", "The proxy refused the connection" and "Signed in,
  but the server did not start a shell". The technical text stays under
  Details.
- **Edit connection** on a failed connection now opens the field that failed,
  for every connection type: the key path, the proxy host (opening the Proxy
  section), the user name after a rejected sign-in, the serial port, or the
  Docker container. Before, it always asked for the host field, which serial
  and Docker connections do not have.
