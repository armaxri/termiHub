### Fixed

- Services: after "Save, apply later", a running SSH tunnel or file server
  keeps showing and copying the address it really listens on, with who can
  reach it, instead of the saved one. Its row says "Restart to apply your
  changes." with a Restart step, and its editor says so only while changes
  wait. A tunnel that reconnects with the saved changes says so in its
  Activity (#6774).
