### Fixed

- SSH, Telnet and FTP: after a rejected sign-in, "Update credentials" is the focused primary
  action, so Enter opens the credential form instead of retrying the same credentials; Retry is
  secondary (#6485).
- SSH, Telnet and FTP: a rejected sign-in states its reason once, with the server's own words
  behind "Details". Telnet and FTP ask for the user name and password and never mention a key;
  SSH still names the key (#6485).
- FTP connect screens label the type "FTP" instead of "Ftp" (#6485).
