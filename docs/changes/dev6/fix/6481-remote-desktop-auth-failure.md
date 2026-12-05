### Fixed

- Remote desktop: after a rejected sign-in, "Update credentials" is the focused primary action,
  so Enter opens the password form instead of retrying the same credentials; Retry is secondary
  (#6481).
- Remote desktop: a rejected sign-in states its reason once, with the server's own words behind
  "Details", and the hint asks RDP for the user name, domain and password and VNC for the
  password, never a key (#6481).
- Remote desktop: a sign-in that times out says which step did not finish ("desk.example did not
  finish signing in within 60 s.") instead of naming the internal helper, and RDP points at the
  server's NLA and security layer settings (#6481).
- "Update credentials" on the failure screens is now sentence case (#6481).
