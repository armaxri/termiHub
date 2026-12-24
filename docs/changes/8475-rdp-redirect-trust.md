### Changed

- Remote desktop: when an RDP server sends the session on to another server,
  the certificate prompt for that server now says so: "desk.example sent you on
  to rdsh-07.corp.example". It names both servers in a "Sent on by" row and says
  which redirect it is from the second one on. The trust choices are unchanged
  (#8475).
