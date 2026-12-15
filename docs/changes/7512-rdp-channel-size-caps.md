### Security

- RDP: a server can no longer make the RDP client buffer a clipboard, audio or drive-redirection
  message larger than 64 MiB, or a dynamic-channel carrier message larger than 64 KiB (#7512).
  Before, a server-declared length let it grow such a message to 4 GiB. A message over the limit
  ends the session.
